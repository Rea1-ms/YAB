import { writable } from 'svelte/store';
import type { ConfigEntry, Meta } from './types';
import { ws } from './ws';
/** 全局 topic（服务端连接建立时自动订阅推送） */
export const meta = writable<Meta | null>(null);
export const configScan = writable<ConfigEntry[]>([]);
export const connected = writable(false);

ws.bindPassive('Meta', (msg) => {
  if (msg.o === 'full') meta.set(msg.v);
  else meta.update((prev) => prev && { ...prev, ...msg.v });
});
ws.bindPassive('ConfigScan', (msg) => configScan.set(msg.v));
ws.onConnection((up) => connected.set(up));
