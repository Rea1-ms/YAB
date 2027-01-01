import { api } from '../../shared/api/api';
import { lastSeen, remember } from '../profile/notices.svelte';
import { connected } from '../../shared/api/connection';

import type { HelpLangEntry } from '../../shared/api/types';

const storageKey = 'yab.seen.help';
type Revisions = Record<string, string>;

const seen = $derived.by((): Revisions | undefined => {
  const saved = lastSeen(storageKey);
  if (!saved) return;
  try {
    const data = JSON.parse(saved);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    // 本地记录损坏时，用下一份有效目录重新建立基线。
  }
});

function syncCatalog(entries: HelpLangEntry[]) {
  if (entries.length && !entries.some((entry) => entry.revisions)) return;
  const previous = seen;
  const next: Revisions = {};
  for (const { lang, files, revisions } of entries) {
    for (const file of files) {
      const key = `${lang}/${file}`;
      // 仅首次将现有文档视作已读。随后保留上次看过的版本，并移除已删除的文件。
      const revision = previous ? previous[key] : revisions?.[file];
      if (revision) next[key] = revision;
    }
  }
  remember(storageKey, JSON.stringify(next));
}

export const helpCatalog = new (class {
  entries = $state.raw<HelpLangEntry[]>([]);
  loading = $state(true);
  failed = $state(false);

  entry(lang: string) {
    return this.entries.find((item) => item.lang === lang);
  }
})();

let pending: Promise<HelpLangEntry[] | undefined> | undefined;

export async function refreshHelp() {
  if (pending) return;
  helpCatalog.loading = true;
  const request = api.help.list();
  pending = request;
  const entries = await request;
  if (pending !== request) return;
  pending = undefined;
  helpCatalog.loading = false;
  helpCatalog.failed = !entries;
  if (entries) {
    syncCatalog(entries);
    helpCatalog.entries = entries.filter((entry) => entry.files.length > 0);
  }
}

export function watchHelp() {
  const unsubscribe = connected.subscribe((online) => {
    if (online) void refreshHelp();
    else pending = undefined;
  });
  return () => {
    unsubscribe();
    pending = undefined;
  };
}

export function unreadDocument(entry: HelpLangEntry, name: string): boolean {
  const revision = entry.revisions?.[name];
  return !!revision && seen?.[`${entry.lang}/${name}`] !== revision;
}

export function hasUnreadHelp(lang: string): boolean {
  const entry = helpCatalog.entry(lang);
  return !!entry && entry.files.some((file) => unreadDocument(entry, file));
}

export function viewedDocument(entry: HelpLangEntry, name: string) {
  if (!unreadDocument(entry, name)) return;
  remember(
    storageKey,
    JSON.stringify({ ...seen, [`${entry.lang}/${name}`]: entry.revisions?.[name] }),
  );
}
