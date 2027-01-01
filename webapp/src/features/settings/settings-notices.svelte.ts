import { untrack } from 'svelte';
import { api } from '../../shared/api/api';
import { connected } from '../../shared/api/connection';

import type { WebSettings } from '../../shared/api/types';

export const webSettings = new (class {
  info = $state.raw<WebSettings>();
  error = $state<string>();
  loading = $state(false);
  pending = $derived.by(() => {
    if (!this.info?.active) return false;
    const { saved, active, port_override } = this.info;
    return saved.host !== active.host || (!port_override && saved.port !== active.port);
  });

  accept(result: WebSettings) {
    this.info = result;
    this.error = undefined;
  }

  async refresh() {
    if (this.loading) return;
    this.loading = true;
    const previous = this.info;
    try {
      const result = await api.web.get();
      // 重连期间的读取不能覆盖更新的保存结果。
      if (this.info !== previous) return;
      if (result?.saved) this.accept(result);
      else this.error = '';
    } catch (error) {
      if (this.info === previous)
        this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
    }
  }
})();

class Shortcut {
  id = $state<string>();
  saved = $state('');
  draft = $state('');
  busy = $state(false);
  error = $state('');
  available = $derived(!!this.id && this.error !== 'missing' && this.error !== 'unavailable');
  private rejected = '';

  constructor(readonly dir: string) {}

  async sync(key?: string, automatic = false) {
    const shortcut = window.yabDesktop?.shortcut;
    if (!shortcut || this.busy) return;
    this.busy = true;
    try {
      const result = await shortcut(this.dir, key, this.id);
      if (result.id) {
        // 自动检查只确认已保存的绑定。手动刷新才放弃未通过校验的草稿。
        const reset = !automatic || this.id !== result.id;
        if (reset) this.rejected = '';
        if (reset || this.draft === this.saved) this.draft = result.key ?? '';
        this.id = result.id;
        this.saved = result.key ?? '';
      } else if (key !== undefined && (result.error === 'invalid' || result.error === 'conflict')) {
        this.rejected = result.error;
      }
      this.error = result.error || this.rejected;
    } catch {
      this.error = 'unavailable';
    } finally {
      this.busy = false;
    }
  }
}

// 只有各配置的快捷键状态需要响应式更新。
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const shortcuts = new Map<string, Shortcut>();

export function forgetShortcut(dir: string) {
  shortcuts.delete(dir);
}

export function shortcutSettings(dir: string) {
  if (!dir || !window.yabDesktop?.shortcut) return;
  let state = shortcuts.get(dir);
  if (!state) {
    state = new Shortcut(dir);
    shortcuts.set(dir, state);
  }
  return state;
}

export function settingsAttention(dir: string): boolean {
  return webSettings.pending || !!shortcutSettings(dir)?.error;
}

let webChecked = false;

export function watchSettings(dir: string) {
  const shortcut = shortcutSettings(dir);
  let online = false;
  const unsubscribe = connected.subscribe((up) => {
    online = up;
    if (!up) {
      webChecked = false;
      return;
    }
    untrack(() => {
      if (!webChecked) {
        webChecked = true;
        void webSettings.refresh();
      }
      void shortcut?.sync(undefined, true);
    });
  });
  function checkRegistration() {
    if (online && (shortcut?.saved || shortcut?.error)) void shortcut.sync(undefined, true);
  }
  if (shortcut) window.addEventListener('focus', checkRegistration);
  return () => {
    unsubscribe();
    if (shortcut) window.removeEventListener('focus', checkRegistration);
  };
}
