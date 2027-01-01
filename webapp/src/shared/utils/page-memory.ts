import { createContext } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
const [location, providePageLocation] = createContext<() => { dir?: string; key: string }>();
export { providePageLocation };

interface PageMemory {
  section?: string;
  target?: string;
  expanded: SvelteMap<string, boolean>;
  offsets: Map<string, number>;
}

// 仅保留本窗口的界面状态，不保存表单值。
const pages = new Map<string | undefined, Map<string, PageMemory>>();

export function forgetPageMemory(dir: string): void {
  pages.delete(dir);
}

export function pageMemory(): PageMemory {
  const { dir, key } = location()();
  return memoryFor(dir, key);
}

export function preparePanel(dir: string, page: string, section: string, panel: string) {
  const memory = memoryFor(dir, page);
  memory.section = section;
  memory.target = `${page}-panel-${panel}`;
  memory.expanded.set(memory.target, true);
  memory.offsets.delete(section);
}

function memoryFor(dir: string | undefined, key: string): PageMemory {
  let profile = pages.get(dir);
  if (!profile) pages.set(dir, (profile = new Map()));
  let memory = profile.get(key);
  if (!memory) {
    memory = { expanded: new SvelteMap(), offsets: new Map() };
    profile.set(key, memory);
  }
  return memory;
}

export function rememberPosition(page: HTMLElement, offsets: Map<string, number>, key: string) {
  const top = offsets.get(key) ?? 0;
  let resize: ResizeObserver | undefined;
  const restore = () => {
    page.scrollTop = top;
    if (page.scrollTop >= top - 1) resize?.disconnect();
  };
  restore();
  // 配置面板可能在页面挂载后才到达。用户开始操作后不再自动定位。
  if (page.scrollTop < top - 1) {
    resize = new ResizeObserver(restore);
    resize.observe(page.firstElementChild!);
  }
  const stop = () => resize?.disconnect();
  const save = () => offsets.set(key, page.scrollTop);
  const events = ['wheel', 'pointerdown', 'keydown', 'focusin'];
  if (resize) for (const event of events) page.addEventListener(event, stop, { passive: true });
  page.addEventListener('scroll', save);
  return () => {
    stop();
    if (resize) for (const event of events) page.removeEventListener(event, stop);
    page.removeEventListener('scroll', save);
  };
}
