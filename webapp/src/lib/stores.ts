import { get, writable, type Writable } from 'svelte/store';
import { ws } from './ws';
import { tNow } from './i18n';
import { toast } from './toast';
import { api } from './api';
import { desktopBackend } from './backend';
import type {
  ConfigArgs,
  ConfigEntry,
  EventItem,
  LogEntry,
  Meta,
  PanelsData,
  RuntimeState,
  ServerData,
} from './types';

const LOG_MAX = 500;
const DIR_PREFIXES = ['Log', 'State', 'ConfigArg', 'EventConfig', 'Panels'] as const;

/** 全局 topic（服务端连接建立时自动订阅推送） */
export const meta = writable<Meta | null>(null);
export const configScan = writable<ConfigEntry[]>([]);
export const connected = writable(false);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 按合并数据：full 覆盖、add 追加（数组）、set 浅合并（对象） */
function applyData(prev: unknown, msg: ServerData): unknown {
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

/** 每个配置目录的五个动态 topic store */
export interface DirStores {
  log: Writable<LogEntry[]>;
  state: Writable<RuntimeState | null>;
  args: Writable<ConfigArgs | null>;
  events: Writable<EventItem[] | null>;
  panels: Writable<PanelsData | null>;
}

const dirStores = new Map<string, DirStores>();
const trackedUnsubs = new Map<string, () => void>();
let activeDir: string | null = null;
let failedGeneration = 0;
desktopBackend.subscribe((backend) => {
  if (backend.generation <= failedGeneration) return;
  failedGeneration = backend.generation;
  for (const stores of dirStores.values()) {
    stores.state.set({ running: false, button: '启动', current: '', waiting: [] });
  }
});

function mergeLogs(previous: LogEntry[], incoming: LogEntry[]): LogEntry[] {
  const seen = new Set<string>();
  return [...previous, ...incoming]
    .filter(({ id }) => {
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .slice(-LOG_MAX);
}

function subDir(dir: string, s: DirStores): void {
  const logKey = `Log:${dir}`;
  if (!trackedUnsubs.has(logKey)) {
    trackedUnsubs.set(
      logKey,
      ws.subscribe(logKey, (msg) => {
        if (msg.o === 'full') {
          const incoming = Array.isArray(msg.v) ? (msg.v as LogEntry[]) : [];
          s.log.update((previous) =>
            failedGeneration ? mergeLogs(previous, incoming) : incoming.slice(-LOG_MAX),
          );
        } else if (msg.o === 'add') {
          s.log.update((cur) => {
            const add = Array.isArray(msg.v) ? (msg.v as LogEntry[]) : [msg.v as LogEntry];
            return mergeLogs(cur, add);
          });
        }
      }),
    );
  }
  const bind = <T>(prefix: string, store: Writable<T>): void => {
    const key = `${prefix}:${dir}`;
    if (!trackedUnsubs.has(key)) {
      trackedUnsubs.set(
        key,
        ws.subscribe(key, (msg) => store.update((p) => applyData(p, msg) as T)),
      );
    }
  };
  bind('State', s.state);
  const configKey = `ConfigArg:${dir}`;
  if (!trackedUnsubs.has(configKey)) {
    trackedUnsubs.set(
      configKey,
      ws.subscribe(configKey, (msg) => {
        if (msg.o === 'full' && isPlainObject(msg.v)) editor(dir).receive(msg.v);
      }),
    );
  }
  bind('EventConfig', s.events);
  bind('Panels', s.panels);
}

/** 获取某配置的动态 topic store（首次调用时向服务端订阅） */
export function getDirStores(dir: string): DirStores {
  let s = dirStores.get(dir);
  if (!s) {
    s = {
      log: writable<LogEntry[]>([]),
      state: writable<RuntimeState | null>(null),
      args: writable<ConfigArgs | null>(null),
      events: writable<EventItem[] | null>(null),
      panels: writable<PanelsData | null>(null),
    };
    dirStores.set(dir, s);
  }
  subDir(dir, s);
  return s;
}

/** 切换激活配置：退订上一个配置的动态 topic，避免无关推送 */
export function setActiveDir(dir: string | null): void {
  if (activeDir === dir) return;
  const old = activeDir;
  activeDir = dir;
  if (old) {
    for (const p of DIR_PREFIXES) {
      const key = `${p}:${old}`;
      const u = trackedUnsubs.get(key);
      if (u) {
        trackedUnsubs.delete(key);
        u();
      }
    }
  }
}

type Change = {
  method: string;
  values: ConfigArgs;
  inputs: [string, number][];
  written?: ConfigArgs;
};
type RenameSession = { revision: unknown; prior?: Change };
type Conflict = { latest: ConfigArgs; mine: ConfigArgs; changed: ConfigArgs };
const editors = new Map<string, ProfileEditor>();

// Each profile has a serialized queue. Never replay edits over an unseen revision.
class ProfileEditor {
  readonly conflict = writable<Conflict | null>(null);
  readonly generation = writable(0);
  private base?: ConfigArgs;
  private latest?: ConfigArgs;
  private changes: Change[] = [];
  private writing?: Change;
  private drafts = new Map<string, number>();
  private discarding = false;
  private input = 0;
  private queue = Promise.resolve(true);
  private ignored = new Set<string>();

  constructor(
    private dir: string,
    private args: DirStores['args'],
  ) {}

  mark(key = '') {
    this.drafts.set(key, ++this.input);
  }

  trackText(key: string, value: string) {
    const input = this.drafts.get(key);
    return async () => {
      // Another editor may be displaying an optimistic value for the same key.
      const pending = () =>
        (this.writing && key in this.writing.values) ||
        this.changes.some((change) => key in change.values);
      if (pending()) await this.queue;
      if (
        input === undefined ||
        this.drafts.get(key) !== input ||
        this.base?.[key] !== value ||
        pending()
      )
        return false;
      this.drafts.delete(key);
      if (!this.writing && this.latest && !this.drafts.size && !this.changes.length) {
        this.base = this.latest;
        this.latest = undefined;
        this.publish();
      }
      return true;
    };
  }

  receive(snapshot: ConfigArgs) {
    if (this.ignored.has(String(snapshot._revision))) return;
    if (this.base && (this.writing || this.drafts.size || this.changes.length)) {
      if (snapshot._revision !== this.base._revision) this.latest = snapshot;
      if (!this.writing) this.publish();
      return;
    }
    this.base = snapshot;
    this.publish();
  }

  private publish() {
    if (!this.base) return;
    const latest = this.latest;
    // A task can update the profile while the same edits are already on disk.
    // Accept that snapshot without replaying writes (especially completed sweeps).
    if (
      latest &&
      !this.writing &&
      this.changes.length &&
      this.changes.every((change) =>
        Object.entries(change.values).every(
          ([key, value]) => JSON.stringify(latest[key]) === JSON.stringify(value),
        ),
      ) &&
      [...this.drafts].every(([key, version]) =>
        this.changes.some((c) => c.inputs.some(([k, v]) => k === key && v === version)),
      )
    ) {
      for (const change of this.changes) change.written = latest;
      this.changes = [];
      this.drafts.clear();
      this.base = latest;
      this.latest = undefined;
    }
    const mine: ConfigArgs = Object.assign({}, ...this.changes.map((c) => c.values));
    const data = { ...this.base };
    delete data._revision;
    this.args.set({ ...data, ...mine });
    const changed = Object.fromEntries(
      Object.entries(this.latest ?? {}).filter(
        ([key, value]) =>
          key !== '_revision' && JSON.stringify(data[key]) !== JSON.stringify(value),
      ),
    );
    this.conflict.set(this.latest && !this.writing ? { latest: this.latest, mine, changed } : null);
  }

  // The dialog owns this snapshot. Opening or cancelling it never marks the page dirty.
  beginRename(displayedName: string) {
    // ConfigScan can arrive before the corresponding profile push or reply.
    // Pin the visible snapshot, or follow just that one in-flight write if it succeeds.
    const snapshot = this.latest ?? this.base;
    const prior =
      !this.latest && this.writing?.values.name === displayedName ? this.writing : undefined;
    const session: RenameSession = { revision: snapshot?._revision, prior };
    return {
      name: prior ? displayedName : String(snapshot?.name ?? displayedName),
      save: (name: string) => this.save('set', { name }, session),
    };
  }

  save(method: string, values: ConfigArgs, rename?: RenameSession): Promise<boolean> {
    if (this.discarding) return Promise.resolve(false);
    if (
      typeof this.base?._revision !== 'string' ||
      (rename && typeof rename.revision !== 'string')
    ) {
      toast('error', tNow()('未取得配置版本，请重新加载后保存'));
      return Promise.resolve(false);
    }
    // Only the form request for this edit may clear it. A separate dialog can write the same key.
    const inputs = rename ? [] : [...this.drafts].filter(([key]) => !key || key in values);
    const change = { method, values, inputs };
    // A corrected draft supersedes the failed or queued edit to the same fields.
    this.changes = this.changes.filter((c) => !Object.keys(c.values).every((k) => k in values));
    this.changes.push(change);
    this.publish();
    return (this.queue = this.queue.then(() => this.send(change, rename)));
  }

  private async send(change: Change, rename?: RenameSession): Promise<boolean> {
    if (rename?.prior) {
      rename.revision = rename.prior.written?._revision ?? rename.revision;
      rename.prior = undefined;
    }
    const revision = rename ? rename.revision : this.base?._revision;
    if (change.written) return true;
    if (!this.changes.includes(change) || this.latest || typeof revision !== 'string') return false;
    const { method, values } = change;
    const key = Object.keys(values)[0];
    const params = method === 'set_fields' ? { values } : { key, value: values[key] };
    this.writing = change;
    const result = await api.config.write(this.dir, method, params, revision);
    this.writing = undefined;
    if (result?.type === 'ack') {
      const written = result.snapshot;
      change.written = written;
      // A later edit in the same dialog may build only on its own successful write.
      if (rename) rename.revision = written._revision;
      if (revision !== written._revision) {
        this.ignored.add(revision);
        if (this.ignored.size > 128) this.ignored.delete(this.ignored.values().next().value!);
      }
      if (this.latest?.['_revision'] === written._revision) this.latest = undefined;
      this.base = written;
      this.changes = this.changes.filter((c) => c !== change);
      for (const [key, version] of change.inputs) {
        if (this.drafts.get(key) === version) this.drafts.delete(key);
      }
      if (!this.drafts.size && !this.changes.length && this.latest) {
        this.base = this.latest;
        this.latest = undefined;
      }
    } else if (result?.type === 'conflict') {
      this.latest ??= result.snapshot;
    } else if (!this.latest) {
      // Validation and transport errors are not saved values. Editors keep their own drafts.
      this.changes = this.changes.filter((c) => c !== change);
    }
    this.publish();
    return !!change.written;
  }

  resolve(keep: boolean) {
    if (!this.latest || this.writing) return;
    this.base = this.latest;
    this.latest = undefined;
    if (!keep) {
      this.changes = [];
      this.drafts.clear();
      // Unmount flushes pending debounced controls. Discard also covers that flush.
      this.discarding = true;
      this.generation.update((n) => n + 1);
      setTimeout(() => {
        this.discarding = false;
      }, 0);
    }
    this.publish();
    if (keep) {
      const input = this.input;
      const pending = [...this.changes];
      this.queue = this.queue.then(async () => {
        for (const change of pending) if (!(await this.send(change))) return false;
        if (this.input === input && !this.drafts.size && !this.latest && !this.changes.length) {
          this.generation.update((n) => n + 1);
        }
        return true;
      });
    }
  }
}

export function editor(dir: string) {
  let value = editors.get(dir);
  if (!value) {
    const stores = dirStores.get(dir) ?? getDirStores(dir);
    value = new ProfileEditor(dir, stores.args);
    editors.set(dir, value);
  }
  return value;
}

export function setConfigValue(dir: string, key: string, value: unknown) {
  return editor(dir).save('set', { [key]: value });
}

export function setConfigFields(dir: string, values: ConfigArgs) {
  return editor(dir).save('set_fields', values);
}

export function setSweep(dir: string, key: string, value: string) {
  return editor(dir).save('set_sweep', { [key]: value });
}

/** 切换单个事件启用状态：乐观更新 + set_event RPC（失败回滚） */
export async function setEventEnabled(
  dir: string,
  funcName: string,
  enabled: boolean,
): Promise<void> {
  const s = getDirStores(dir);
  const prev = get(s.events);
  if (prev) s.events.set(prev.map((e) => (e.func_name === funcName ? { ...e, enabled } : e)));
  const r = await api.schedule.set(dir, funcName, { enabled });
  if (r === undefined && prev) s.events.set(prev);
}
