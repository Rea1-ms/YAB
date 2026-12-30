import { SvelteMap } from 'svelte/reactivity';
import { equal } from '../../shared/utils/merge.ts';

interface JsonDraft {
  raw: string;
  cancel: () => Promise<boolean>;
}

// In-memory only. Drafts may contain credentials and incomplete JSON.
const profiles = new Map<string, SvelteMap<string, JsonDraft>>();

export function advancedDrafts(dir: string) {
  let drafts = profiles.get(dir);
  if (!drafts) {
    drafts = new SvelteMap<string, JsonDraft>();
    profiles.set(dir, drafts);
  }
  return drafts;
}

export function forgetAdvancedDraft(dir: string) {
  profiles.get(dir)?.clear();
  profiles.delete(dir);
}

export function clearAppliedDrafts(dir: string, values: Record<string, unknown>) {
  const drafts = profiles.get(dir);
  if (!drafts) return;
  for (const [key, draft] of drafts) {
    if (!Object.hasOwn(values, key)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft.raw);
    } catch {
      continue;
    }
    if (equal(parsed, values[key])) drafts.delete(key);
  }
}
