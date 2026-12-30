import { writable } from 'svelte/store';
import type {
  ConfigArgs,
  EventItem,
  LogEntry,
  PanelsData,
  RuntimeState,
} from '../../shared/api/types';
import { tNow } from '../../shared/i18n';
import { toast } from '../../shared/utils/toast';
import { api } from '../../shared/api/api';
import { ProfileEditor } from './editor';

function createProfile(dir: string) {
  const editor = new ProfileEditor(dir, api.config.write, () =>
    toast('error', tNow()('未取得配置版本，请重新加载后保存')),
  );
  return {
    editor,
    args: editor.args,
    log: writable<LogEntry[]>([]),
    state: writable<RuntimeState | null>(null),
    events: writable<EventItem[] | null>(null),
    panels: writable<PanelsData | null>(null),
  };
}
type Profile = ReturnType<typeof createProfile>;
const profiles = new Map<string, Profile>();

/** 读取缓存不会建立网络订阅。 */
export function getDirStores(dir: string) {
  let profile = profiles.get(dir);
  if (!profile) {
    profile = createProfile(dir);
    profiles.set(dir, profile);
  }
  return profile;
}
export function editor(dir: string) {
  return getDirStores(dir).editor;
}
export function releaseProfile(dir: string) {
  const profile = profiles.get(dir);
  if (!profile) return;
  profiles.delete(dir);
  profile.editor.dispose();
}
export function resetRuntime() {
  for (const profile of profiles.values())
    profile.state.set({ running: false, button: '启动', current: '', waiting: [] });
}
export function setConfigValue(dir: string, key: string, value: unknown) {
  return editor(dir).save('set', { [key]: value });
}

export function setConfigFields(dir: string, values: ConfigArgs) {
  return editor(dir).save('set_fields', values);
}

export function setSweep(dir: string, key: string, value: string) {
  return editor(dir).save('set_sweep', { [key]: value });
}
