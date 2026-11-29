import { getContext, onDestroy, setContext } from 'svelte';
import { tNow } from './i18n';
import { toast } from './toast';

type Save = () => Promise<boolean>;
const scopeKey = Symbol('autoSave');
const inputDelay = 500;

/** 一个可合并修改的保存队列，例如文本字段或需要一起保存的多个值。 */
export function createAutoSave() {
  let queued: Save | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | undefined;
  let failed: Save | undefined;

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
          saving = undefined;
        });
    }
  }

  function schedule(save: Save): void {
    queued = save;
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      void drain(false);
    }, inputDelay);
  }

  function commit(save: Save): Promise<boolean> {
    queued = save;
    return flush();
  }

  function flush(retry = false): Promise<boolean> {
    if (retry && !queued && !saving) queued = failed;
    return drain(true);
  }

  return { schedule, commit, flush };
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
