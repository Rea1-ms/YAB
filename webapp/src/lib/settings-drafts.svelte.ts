import type { CloseAction } from './desktop';
import type { ConfigArgs, PushChannel, WebSettings } from './types';

export interface PushDraft {
  channels: PushChannel[];
  extraParams: string[];
}

export interface WebSettingsDraft {
  host: string;
  port: string;
}

interface ProfileDraft {
  fields: ConfigArgs;
  push?: PushDraft;
  saving: boolean;
}

interface GlobalDraft {
  web?: WebSettingsDraft;
  closeAction?: CloseAction;
  webSettings?: WebSettings;
  savedCloseAction?: CloseAction;
  saving: boolean;
}

// 仅在当前窗口保留草稿，推送凭据不写入浏览器存储。
// 缓存按目录查找，只有各配置的草稿需要响应式更新。
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const profiles = new Map<string, ProfileDraft>();
export const globalDraft: GlobalDraft = $state({ saving: false });

export function getProfileDraft(dir: string): ProfileDraft {
  const existing = profiles.get(dir);
  if (existing) return existing;
  const draft: ProfileDraft = $state({ fields: {}, saving: false });
  profiles.set(dir, draft);
  return draft;
}

export function forgetProfileDraft(dir: string): void {
  profiles.delete(dir);
}
