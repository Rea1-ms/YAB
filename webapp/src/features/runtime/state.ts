import type { RuntimeState } from '../../shared/api/types';
import { directoryStore } from '../../shared/utils/directory-store.ts';
const stores = directoryStore<RuntimeState | null>(() => null);
export const getRuntime = stores.get;
export const releaseRuntime = stores.release;
export function resetRuntime() {
  stores.reset(() => ({ running: false, button: '启动', current: '', waiting: [] }));
}
