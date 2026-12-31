import { createAutoSave } from '../../shared/utils/auto-save';
import type { PushChannel } from '../../shared/api/types';

export interface PushDraft {
  channels: PushChannel[];
  extraParams: string[];
}

export interface PushEditor {
  draft?: PushDraft;
  revision: number;
  autoSave: ReturnType<typeof createAutoSave>;
  validationError?: string;
}

interface ProfileDraft {
  push: PushEditor;
}

// 仅在当前窗口保留草稿，推送凭据不写入浏览器存储。
// 缓存按目录查找，只有各配置的草稿需要响应式更新。
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const profiles = new Map<string, ProfileDraft>();

export function getProfileDraft(dir: string): ProfileDraft {
  const existing = profiles.get(dir);
  if (existing) return existing;
  const draft: ProfileDraft = $state({
    push: { revision: 0, autoSave: createAutoSave() },
  });
  profiles.set(dir, draft);
  return draft;
}

export function forgetProfileDraft(dir: string): void {
  profiles.delete(dir);
}
