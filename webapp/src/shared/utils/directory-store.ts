import { writable, type Writable } from 'svelte/store';
export function directoryStore<T>(initial: () => T) {
  const byDir = new Map<string, Writable<T>>();
  return {
    get(dir: string) {
      let store = byDir.get(dir);
      if (!store) {
        store = writable(initial());
        byDir.set(dir, store);
      }
      return store;
    },
    release(dir: string) {
      byDir.delete(dir);
    },
    reset(value: () => T) {
      for (const store of byDir.values()) store.set(value());
    },
  };
}
