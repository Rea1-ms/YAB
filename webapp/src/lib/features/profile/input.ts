import { editor } from '../../stores';

export function trackInput(dir: string, event: Event) {
  const el = event.target;
  if (
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && ['text', 'number', 'password', 'email'].includes(el.type))
  ) {
    editor(dir).mark(el.closest<HTMLElement>('[data-config-key]')?.dataset.configKey);
  }
}
