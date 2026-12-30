import { get, type Writable } from 'svelte/store';
import type { EventItem, Hms } from '../../types';

export type EventDraft = Pick<
  EventItem,
  'daily_reset' | 'disabled_time_range' | 'pre_task' | 'post_task'
>;
export type EventPatch = EventDraft | Pick<EventItem, 'enabled'> | Pick<EventItem, 'next_tick'>;

export function toInt(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

function hms(value: Hms): Hms {
  return [toInt(value?.[0]), toInt(value?.[1]), toInt(value?.[2])];
}

export function makeDraft(event: EventDraft): EventDraft {
  return {
    daily_reset: (event.daily_reset ?? []).map(hms),
    disabled_time_range: (event.disabled_time_range ?? []).map((r) => [hms(r?.[0]), hms(r?.[1])]),
    pre_task: [...(event.pre_task ?? [])],
    post_task: [...(event.post_task ?? [])],
  };
}

export async function setEnabled(
  events: Writable<EventItem[] | null>,
  item: EventItem,
  enabled: boolean,
  save: (patch: Pick<EventItem, 'enabled'>) => Promise<null | undefined>,
) {
  const rows = get(events);
  if (!rows) return;
  const index = rows.indexOf(item);
  if (index < 0) return;
  const pending = { ...item, enabled };
  const next = rows.slice();
  next[index] = pending;
  events.set(next);
  if ((await save({ enabled })) !== undefined) return;
  // 后端全量推送会替换行对象，旧请求失败时不能覆盖新快照。
  const current = get(events);
  if (current?.[index] !== pending) return;
  const restored = current.slice();
  restored[index] = item;
  events.set(restored);
}
