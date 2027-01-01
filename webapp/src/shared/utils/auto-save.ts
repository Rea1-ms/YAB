import { getContext, onDestroy, setContext } from 'svelte';
import { readonly, writable } from 'svelte/store';
import { tNow } from '../i18n';
import { toast } from './toast';

type Save = () => Promise<boolean>;
const scopeKey = Symbol('autoSave');
const inputDelay = 500;
const feedbackDelay = 300;

/** 一个可合并修改的保存队列，例如文本字段或需要一起保存的多个值。 */
export function createAutoSave() {
  let queued: Save | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | undefined;
  let failed: Save | undefined;
  const status = writable<'idle' | 'saving' | 'failed'>('idle');

  function clearTimer(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  async function drain(force: boolean): Promise<boolean> {
    while (true) {
      if (force) clearTimer();
      if (saving) {
        await saving;
        continue;
      }
      if (!queued || timer !== undefined) return !failed;

      const save = queued;
      queued = undefined;
      const feedback = setTimeout(() => status.set('saving'), feedbackDelay);
      saving = Promise.resolve()
        .then(save)
        .then((result) => {
          failed = result ? undefined : save;
        })
        .catch(() => {
          failed = save;
          toast('error', tNow()('设置保存失败，请重试'));
        })
        .finally(() => {
          clearTimeout(feedback);
          saving = undefined;
          if (!queued) status.set(failed ? 'failed' : 'idle');
        });
    }
  }

  function enqueue(save: Save): void {
    queued = save;
    if (!saving) status.set('idle');
  }

  function schedule(save: Save): void {
    enqueue(save);
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void drain(false);
    }, inputDelay);
  }

  function commit(save: Save): Promise<boolean> {
    enqueue(save);
    return flush();
  }

  function flush(retry = false): Promise<boolean> {
    if (retry && failed && !queued && !saving) enqueue(failed);
    return drain(true);
  }

  return { schedule, commit, flush, status: readonly(status) };
}

export function useAutoSaveScope(): void {
  setContext(scopeKey, new Set<Save>());
}

export function useAutoSave() {
  const scope = getContext<Set<Save> | undefined>(scopeKey);
  const queue = createAutoSave();
  const flushForAction = () => queue.flush(true);
  scope?.add(flushForAction);
  onDestroy(() => {
    void queue.flush().finally(() => scope?.delete(flushForAction));
  });
  return queue;
}

export function useFlushAutoSaves(): Save {
  const scope = getContext<Set<Save> | undefined>(scopeKey);
  return async () =>
    (await Promise.all(Array.from(scope ?? [], (flush) => flush()))).every(Boolean);
}
