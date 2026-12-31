import { editor } from './stores';

export function trackInput(dir: string, event: Event) {
  const el = event.target;
  if (
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && ['text', 'number', 'password', 'email'].includes(el.type))
  ) {
    const key = el.closest<HTMLElement>('[data-config-key]')?.dataset.configKey;
    if (key) editor(dir).mark(key);
  }
}
