import { get, type Writable } from 'svelte/store';
import { desktopBackend } from '../shared/api/backend';
import { applyData, configScan, isPlainObject } from '../shared/api/connection';
import { ws } from '../shared/api/ws';
import type { LogEntry } from '../shared/api/types';
import { forgetPageMemory } from '../shared/utils/page-memory';
import { getDirStores, releaseProfile, resetRuntime } from '../features/profile/stores';
import { forgetProfileDraft } from '../features/settings/settings-drafts.svelte';
import { forgetShortcut } from '../features/settings/settings-notices.svelte';
import { LOG_MAX, mergeLogs } from '../features/logs/entries';

// 以目录列表推送为准，包括在另一个窗口删除的配置。
export function watchProfiles() {
  let previous = new Set<string>();
  const stopScan = configScan.subscribe((list) => {
    const next = new Set(list.map((p) => p.dir));
    for (const dir of previous) {
      if (next.has(dir)) continue;
      releaseProfile(dir);
      forgetProfileDraft(dir);
      forgetPageMemory(dir);
      forgetShortcut(dir);
    }
    previous = next;
  });
  let generation = 0;
  const stopBackend = desktopBackend.subscribe((state) => {
    if (state.generation <= generation) return;
    generation = state.generation;
    resetRuntime();
  });
  return () => {
    stopScan();
    stopBackend();
  };
}

export function subscribeProfile(dir: string) {
  const s = getDirStores(dir);
  const bind = <T>(prefix: 'State' | 'EventConfig' | 'Panels', store: Writable<T>) =>
    ws.subscribe(prefix + ':' + dir, (msg) => store.update((prev) => applyData(prev, msg) as T));
  const stop = [
    ws.subscribe('Log:' + dir, (msg) => {
      if (msg.o === 'full') {
        const incoming = Array.isArray(msg.v) ? (msg.v as LogEntry[]) : [];
        s.log.update((previous) =>
          get(desktopBackend).generation ? mergeLogs(previous, incoming) : incoming.slice(-LOG_MAX),
        );
      } else if (msg.o === 'add') {
        s.log.update((cur) => {
          const add = Array.isArray(msg.v) ? (msg.v as LogEntry[]) : [msg.v as LogEntry];
          return mergeLogs(cur, add);
        });
      }
    }),
    bind('State', s.state),
    ws.subscribe('ConfigArg:' + dir, (msg) => {
      if (msg.o === 'full' && isPlainObject(msg.v)) s.editor.receive(msg.v);
    }),
    bind('EventConfig', s.events),
    bind('Panels', s.panels),
  ];
  return () => {
    for (const unsubscribe of stop) unsubscribe();
  };
}
