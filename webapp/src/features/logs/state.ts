import type { LogEntry } from '../../shared/api/types';
import { directoryStore } from '../../shared/utils/directory-store.ts';
const stores = directoryStore<LogEntry[]>(() => []);
export const getLogs = stores.get;
export const releaseLogs = stores.release;
