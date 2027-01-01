import type { EventItem, EventPatch } from '../../shared/api/types';
import { mergeFields, type ConflictRow } from '../../shared/utils/merge.ts';
import type { EventDraft } from './events';

export type BatchAction = 'enable' | 'disable' | 'refresh';
type Decision = {
  task?: string;
  rows: ConflictRow[];
  canKeep: boolean;
  resolve: (keep: boolean) => void;
};
export interface ScheduleDraft {
  expanded: string | null;
  drafts: Record<string, { base: EventItem; mine: EventDraft }>;
  pending: Set<string>;
  batching: boolean;
  decisions: Decision[];
  forgotten?: boolean;
}

const sessions = new Map<string, ScheduleDraft>();

export function scheduleDraft(dir: string, create: () => ScheduleDraft) {
  const existing = sessions.get(dir);
  if (existing) return existing;
  const session = create();
  sessions.set(dir, session);
  return session;
}

export function forgetScheduleDraft(dir: string) {
  const session = sessions.get(dir);
  sessions.delete(dir);
  if (!session) return;
  session.forgotten = true;
  for (const decision of session.decisions.splice(0)) decision.resolve(false);
}

export function confirmSchedule(
  dir: string,
  session: ScheduleDraft,
  rows: ConflictRow[],
  canKeep = true,
  task?: string,
) {
  if (sessions.get(dir) !== session) return Promise.resolve(false);
  return new Promise<boolean>((resolve) =>
    session.decisions.push({ task, rows, canKeep, resolve }),
  );
}

export function eventChanges(base: EventItem, latest: EventItem, mine: EventPatch) {
  return mergeFields({ ...base }, { ...latest }, mine);
}

export function batchChanges(
  base: EventItem[],
  latest: EventItem[],
  action: BatchAction,
  refreshLabel: string,
) {
  const previous = new Map(base.map((item) => [item.func_name, item]));
  const key = action === 'refresh' ? 'next_tick' : 'enabled';
  // 刷新使用服务端实际提交时间，不能把本机当前秒当成将写入的值。
  const mine = action === 'refresh' ? refreshLabel : action === 'enable';
  const rows: ConflictRow[] = [];
  for (const item of latest) {
    const before = previous.get(item.func_name);
    if (!before) break;
    previous.delete(item.func_name);
    if (before[key] !== item[key] && item[key] !== mine) {
      rows.push({ key: `${item.func_name}.${key}`, base: before[key], latest: item[key], mine });
    }
  }
  if (previous.size || latest.length !== base.length) {
    const names = (items: EventItem[]) => items.map((item) => item.func_name);
    return {
      rows: [{ key: 'func_name', base: names(base), latest: names(latest), mine: names(base) }],
      canKeep: false,
    };
  }
  return { rows, canKeep: true };
}
