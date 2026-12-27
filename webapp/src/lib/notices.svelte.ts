import { SvelteMap } from 'svelte/reactivity';
import type { DesktopUpdateState } from './desktop';
import type { ConfigArgs, Panel } from './types';
import { lessonSettings } from './lesson';
import { toPlainStrings } from './components/fields/shared';
import { visiblePageTop } from './input-behavior';

// 只记录已看过的版本或目录，不把查看动作写回游戏配置。
const seen = new SvelteMap<string, string>();
function lastSeen(key: string): string {
  const cached = seen.get(key);
  if (cached !== undefined) return cached;
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function remember(key: string, value: string) {
  if (lastSeen(key) === value) return;
  seen.set(key, value);
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // 禁用本地存储时，在当前窗口内仍可标为已读。
  }
}

const updateKey = 'yab.seen.update';
export const updates = new (class {
  version = $state('');
  unread = $derived(!!this.version && lastSeen(updateKey) !== this.version);

  listen() {
    const bridge = window.yabDesktop;
    if (!bridge?.getUpdateState) return;
    let revision = -1;
    const receive = (state: DesktopUpdateState) => {
      if (state.revision < revision) return;
      revision = state.revision;
      if (state.enabled && state.latestVersion) this.version = state.latestVersion;
      else if (!state.enabled || state.phase === 'current') this.version = '';
    };
    const unsubscribe = bridge.onUpdateState?.(receive);
    // 只读取启动检查快照。读取失败时仍可接收定时检查结果。
    void bridge.getUpdateState().then(receive, () => {});
    return () => {
      revision = Infinity;
      unsubscribe?.();
    };
  }

  viewed(version: string) {
    remember(updateKey, version);
  }
})();

export type Review = { key: string; field: string; signature: string };

export function pendingReviews(dir: string, panels: Panel[], args: ConfigArgs) {
  const pending = new SvelteMap<string, Review>();
  for (const panel of panels) {
    if (panel.page !== 'config') continue;
    for (const group of panel.groups) {
      for (const field of group.fields) {
        if (!field.key || (field.type !== 'shop_checklist' && field.type !== 'lesson_editor'))
          continue;
        const key = `yab.seen.${encodeURIComponent(dir)}.${field.key}`;
        const lesson = field.type === 'lesson_editor';
        const required = lesson
          ? lessonSettings(
              toPlainStrings(field.options),
              field.levels ?? [],
              args.lesson_region_catalog,
              args[field.key],
              args.lesson_each_region_object_priority,
            ).review
          : args[field.key + 'NeedsReview'];
        if (!required) {
          remember(key, '');
          continue;
        }
        const catalog = lesson
          ? args.lesson_region_catalog
          : args[
              field.key === 'CommonShopList' ? 'CommonShopCatalog' : 'TacticalChallengeShopCatalog'
            ];
        const signature = JSON.stringify([
          args.server,
          field.options,
          args[field.key],
          catalog,
          lesson ? args.lesson_each_region_object_priority : undefined,
        ]);
        if (lastSeen(key) !== signature)
          pending.set(panel.id, { key, field: field.key, signature });
      }
    }
  }
  return pending;
}

export function readWhenVisible(review: Review) {
  return (node: HTMLElement) => {
    // 未选中的分类也会挂载。只有核对提示真正进入视口时才消除红点。
    const message = node.querySelector('[role=status]');
    const page = node.closest('.page-viewport');
    if (!message || !page) return;
    let observer: IntersectionObserver;
    const observe = () => {
      observer?.disconnect();
      const bounds = page.getBoundingClientRect();
      const header = visiblePageTop(page, bounds) - bounds.top;
      observer = new IntersectionObserver(
        ([entry]) => {
          if (!entry?.isIntersecting || entry.intersectionRatio < 0.25) return;
          observer.disconnect();
          remember(review.key, review.signature);
        },
        { root: page, rootMargin: `-${header}px 0px 0px`, threshold: 0.25 },
      );
      observer.observe(message);
    };
    observe();
    window.addEventListener('resize', observe);
    return () => {
      window.removeEventListener('resize', observe);
      observer.disconnect();
    };
  };
}
