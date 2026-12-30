import { get } from 'svelte/store';
import { desktopBackend } from '../shared/api/backend';
import { configScan } from '../shared/api/connection';
import { ws } from '../shared/api/ws';
import { forgetPageMemory } from '../shared/utils/page-memory';
import { getDirStores, releaseProfile } from '../features/profile/stores';
import { getRuntime, releaseRuntime, resetRuntime } from '../features/runtime/state';
import { getEvents, releaseEvents } from '../features/scheduler/state';
import { getLogs, releaseLogs } from '../features/logs/state';
import { forgetScheduleDraft } from '../features/scheduler/drafts';
import { forgetAdvancedDraft } from '../features/profile/drafts';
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
      releaseRuntime(dir);
      releaseLogs(dir);
      releaseEvents(dir);
      forgetScheduleDraft(dir);
      forgetAdvancedDraft(dir);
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

// 全局更新页也能重命名，单独订阅轻量配置，不加载日志或调度。
export function subscribeConfig(dir: string) {
  const profile = getDirStores(dir);
  return ws.subscribe(`ConfigArg:${dir}`, (msg) => profile.editor.receive(msg.v));
}

export function subscribeProfile(dir: string) {
  const { panels } = getDirStores(dir);
  const runtime = getRuntime(dir),
    events = getEvents(dir),
    log = getLogs(dir);
  const stop = [
    ws.subscribe(`Log:${dir}`, (msg) => {
      const rows = Array.isArray(msg.v) ? msg.v : [msg.v];
      if (msg.o === 'full' && !get(desktopBackend).generation) log.set(rows.slice(-LOG_MAX));
      else log.update((previous) => mergeLogs(previous, rows));
    }),
    ws.subscribe(`State:${dir}`, (msg) => {
      if (msg.o === 'full') runtime.set(msg.v);
      else runtime.update((previous) => (previous ? { ...previous, ...msg.v } : null));
    }),
    ws.subscribe(`EventConfig:${dir}`, (msg) => events.set(msg.v)),
    ws.subscribe(`Panels:${dir}`, (msg) => panels.set(msg.v)),
  ];
  return () => {
    for (const unsubscribe of stop) unsubscribe();
  };
}
