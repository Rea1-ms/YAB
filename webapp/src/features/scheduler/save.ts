import { api } from '../../shared/api/api';
import type { EventItem, EventPatch } from '../../shared/api/types';
import { tNow } from '../../shared/i18n';
import { toast } from '../../shared/utils/toast';
import {
  batchChanges,
  confirmSchedule,
  eventChanges,
  type BatchAction,
  type ScheduleDraft,
} from './drafts';

export async function saveEvent(
  dir: string,
  session: ScheduleDraft,
  base: EventItem,
  mine: EventPatch,
  discard?: () => void,
) {
  let current = base;
  let { patch } = eventChanges(base, current, mine);
  while (Object.keys(patch).length) {
    if (session.forgotten) return undefined;
    const result = await api.schedule.set(dir, current, patch);
    if (!result) return result;
    const latest = result.conflict.find((item) => item.func_name === base.func_name);
    if (!latest || !latest._revision || latest._revision === current._revision) {
      toast('error', tNow()('设置保存失败，请重试'));
      return undefined;
    }
    const changes = eventChanges(current, latest, patch);
    if (
      changes.rows.length &&
      !(await confirmSchedule(
        dir,
        session,
        changes.rows,
        true,
        latest.event_name || latest.func_name,
      ))
    ) {
      discard?.();
      return undefined;
    }
    current = latest;
    patch = changes.patch;
  }
  return null;
}

export async function saveBatch(
  dir: string,
  session: ScheduleDraft,
  base: EventItem[],
  action: BatchAction,
) {
  let current = base;
  while (current.length && !session.forgotten) {
    const revisions: Record<string, string> = {};
    for (const item of current) {
      if (!item._revision) {
        toast('error', tNow()('设置保存失败，请重试'));
        return;
      }
      revisions[item.func_name] = item._revision;
    }
    const result =
      action === 'refresh'
        ? await api.schedule.refreshAll(dir, revisions)
        : await api.schedule.enableAll(dir, action === 'enable', revisions);
    if (!result) return;
    const latest = result.conflict;
    const { rows, canKeep } = batchChanges(current, latest, action, tNow()('刷新执行时间'));
    if (rows.length && !(await confirmSchedule(dir, session, rows, canKeep))) return;
    if (!canKeep) return;
    if (latest.every((item) => item._revision === revisions[item.func_name])) {
      toast('error', tNow()('设置保存失败，请重试'));
      return;
    }
    current = latest;
  }
}
