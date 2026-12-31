import { request } from './request';
import type { ClientMsg, RpcCall, ServerData, TopicData } from './types';
import { isPlainObject, validatePush, validateReply, validateWrite } from './runtime';
import { toast } from '../utils/toast';
import { tNow } from '../i18n';

type DataHandler<T extends keyof TopicData = keyof TopicData> = (msg: ServerData<T>) => void;
export type ConnHandler = (up: boolean) => void;

interface Pending {
  topic: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

const MAX_BACKOFF_MS = 10000;

function forTopic<T extends keyof TopicData>(topic: T, handler: DataHandler<T>): DataHandler {
  function matches(msg: ServerData): msg is ServerData & ServerData<T> {
    return msg.t === topic;
  }
  return (msg) => {
    if (matches(msg)) handler(msg);
  };
}

/**
 * WebSocket 管理：topic 订阅（引用计数，归零自动 unsub）、
 * 断线指数退避重连（重连后重新订阅）、RPC Promise 封装。
 * 回执与推送到达顺序不固定，按 i / o 字段区分。
 */
class WebsocketManager {
  private ws: WebSocket | null = null;
  private topics = new Set<string>();
  private handlers = new Map<string, Set<DataHandler>>();
  private connHandlers = new Set<ConnHandler>();
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private backoffMs = 1000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  connect(): void {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${proto}//${location.host}/api/ws`);
    this.ws = socket;
    socket.onopen = () => {
      this.backoffMs = 1000;
      // 重连后重新订阅所有动态 topic；Meta/ConfigScan 由服务端在连接建立时自动订阅
      for (const topic of this.topics) this.rawSend({ t: topic, o: 'sub' });
      for (const h of [...this.connHandlers]) h(true);
    };
    socket.onmessage = (ev) => this.onMessage(String(ev.data));
    socket.onclose = () => this.onDown();
  }

  /** 订阅 topic，返回取消订阅函数（最后一个处理器移除时发送 unsub） */
  subscribe<T extends keyof TopicData>(topic: T, handler: DataHandler<T>): () => void {
    const receive = forTopic(topic, handler);
    let set = this.handlers.get(topic);
    const first = !set;
    if (!set) {
      set = new Set();
      this.handlers.set(topic, set);
    }
    set.add(receive);
    if (first) {
      this.topics.add(topic);
      this.rawSend({ t: topic, o: 'sub' });
    }
    return () => {
      const cur = this.handlers.get(topic);
      if (!cur || !cur.delete(receive)) return;
      if (cur.size === 0) {
        this.handlers.delete(topic);
        this.topics.delete(topic);
        this.rawSend({ t: topic, o: 'unsub' });
      }
    };
  }

  /** 注册全局自动订阅 topic（Meta/ConfigScan）的处理器，不发送 sub */
  bindPassive<T extends 'Meta' | 'ConfigScan'>(topic: T, handler: DataHandler<T>): void {
    let set = this.handlers.get(topic);
    if (!set) {
      set = new Set();
      this.handlers.set(topic, set);
    }
    set.add(forTopic(topic, handler));
  }

  onConnection(handler: ConnHandler): () => void {
    this.connHandlers.add(handler);
    return () => this.connHandlers.delete(handler);
  }

  /** 发出后按请求号等待回执，发送失败、超时或断线都会清理等待项。 */
  async rpc<T = unknown>(...call: RpcCall): Promise<T> {
    const [topic, fn, args = {}, timeoutMs] = call;
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error(tNow()('未连接到后端服务'));
    }
    validateWrite(call);
    const id = this.nextId++;
    try {
      const result = await request<unknown>(
        (signal) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            this.pending.set(id, { topic, resolve, reject });
            this.rawSend({ t: topic, o: 'rpc', f: fn, v: args, i: id });
          }),
        { timeoutMs, rpc: `${topic}.${fn}` },
      );
      validateReply(call, result);
      return result as T;
    } finally {
      this.pending.delete(id);
    }
  }

  private rawSend(msg: ClientMsg): void {
    const socket = this.ws;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
  }

  private onMessage(raw: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      toast('error', '后端消息不是有效的 JSON');
      return;
    }
    if (isPlainObject(msg) && typeof msg.i === 'number') {
      const pending = this.pending.get(msg.i);
      if (!pending) return;
      if (
        msg.t !== pending.topic ||
        (msg.e != null && typeof msg.e !== 'string') ||
        (msg.e == null && !('r' in msg))
      ) {
        pending.reject(new Error('后端 RPC 回执格式错误'));
      } else if (typeof msg.e === 'string') pending.reject(new Error(msg.e));
      else pending.resolve(msg.r);
      return;
    }
    if (isPlainObject(msg) && typeof msg.e === 'string') {
      toast('error', msg.e);
      return;
    }
    try {
      validatePush(msg);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : '后端消息格式错误');
      return;
    }
    const set = this.handlers.get(msg.t);
    if (set) for (const h of [...set]) h(msg);
  }

  private onDown(): void {
    this.ws = null;
    for (const p of this.pending.values()) p.reject(new Error(tNow()('连接已断开')));
    this.pending.clear();
    for (const h of [...this.connHandlers]) h(false);
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}

export const ws = new WebsocketManager();
