import type { EventItem } from '../../shared/api/types';
import { directoryStore } from '../../shared/utils/directory-store.ts';
const stores = directoryStore<EventItem[] | null>(() => null);
export const getEvents = stores.get;
export const releaseEvents = stores.release;
