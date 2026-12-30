import { writable } from 'svelte/store';
import type { ConfigEntry, Meta, ServerData } from './types';
import { ws } from './ws';
/** 全局 topic（服务端连接建立时自动订阅推送） */
export const meta = writable<Meta | null>(null);
export const configScan = writable<ConfigEntry[]>([]);
export const connected = writable(false);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 按合并数据：full 覆盖、add 追加（数组）、set 浅合并（对象） */
export function applyData(prev: unknown, msg: ServerData): unknown {
  const v = msg.v;
  if (msg.o === 'full') return v;
  if (msg.o === 'add') {
    if (Array.isArray(prev)) return [...prev, ...(Array.isArray(v) ? v : [v])];
    return v;
  }
  if (isPlainObject(prev) && isPlainObject(v)) return { ...prev, ...v };
  return v;
}

ws.bindPassive('Meta', (msg) => meta.update((prev) => applyData(prev, msg) as Meta));
ws.bindPassive('ConfigScan', (msg) =>
  configScan.update((prev) => applyData(prev, msg) as ConfigEntry[]),
);
ws.onConnection((up) => connected.set(up));
