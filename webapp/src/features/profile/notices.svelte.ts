import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { DesktopUpdateState } from '../../shared/api/desktop';
import type { ConfigArgs, PanelsData } from '../../shared/api/types';
import { lessonSettings } from './lesson';
import { toPlainStrings } from './fields/shared';
import { visiblePageTop } from '../../shared/utils/input-behavior';

// 只记录已看过的版本或目录，不把查看动作写回游戏配置。
const seen = new SvelteMap<string, string>();
export function lastSeen(key: string): string {
  const cached = seen.get(key);
  if (cached !== undefined) return cached;
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function remember(key: string, value: string) {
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
  downloaded = $state(false);
  unread = $derived(!!this.version && lastSeen(updateKey) !== this.version);

  listen() {
    const bridge = window.yabDesktop;
    if (!bridge?.getUpdateState) return;
    let revision = -1;
    const receive = (state: DesktopUpdateState) => {
      if (state.revision < revision) return;
      revision = state.revision;
      this.downloaded = state.enabled && state.phase === 'downloaded';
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

export type ItemNotice = { kind: 'new' | 'activity' | 'review'; read: () => void };
export type PanelBadge = {
  unread: boolean;
  attention: boolean;
  fields: Map<string, ItemNotice>;
  pendingField?: string;
};
export type PanelNotices = ReadonlyMap<string, PanelBadge>;

// 第一次只记录现有条目。按稳定标识比较，排序和译名变化不算新增。
export function additions(key: string, ids: string[]) {
  const notices = new SvelteMap<string, ItemNotice>();
  if (!ids.length) return notices;
  const stored = lastSeen(key);
  const idsNow = new SvelteSet(ids);
  let known: string[] | undefined;
  if (stored) {
    try {
      const parsed: unknown = JSON.parse(stored);
      if (Array.isArray(parsed)) known = parsed.filter((id) => idsNow.has(id));
    } catch {
      // 损坏的本地记录重新建立基线。
    }
  }
  known ??= [...idsNow];
  remember(key, JSON.stringify(known));
  for (const id of known) idsNow.delete(id);
  for (const id of idsNow) {
    notices.set(id, {
      kind: 'new',
      read() {
        const current: string[] = JSON.parse(lastSeen(key));
        if (!current.includes(id)) remember(key, JSON.stringify([...current, id]));
      },
    });
  }
  return notices;
}

export function panelNotices(dir: string, data: PanelsData, args: ConfigArgs) {
  const result = new SvelteMap<string, PanelBadge>();
  const prefix = `yab.seen.${encodeURIComponent(dir)}.`;
  const ids = data.panels.flatMap((p) =>
    p.groups.flatMap((g) =>
      g.fields.flatMap((f) => (f.key && !f.key.startsWith('__') ? [f.key] : [])),
    ),
  );
  const added = additions(prefix + 'fields', ids);
  for (const panel of data.panels) {
    const fields = new SvelteMap<string, ItemNotice>();
    let pendingField: string | undefined;
    for (const group of panel.groups) {
      for (const field of group.fields) {
        if (!field.key) continue;
        const fresh = added.get(field.key);
        if (fresh) fields.set(field.key, fresh);
        if (field.key === '__activity_actions' && data.activity) {
          const { server, id, revision } = data.activity;
          const key = prefix + 'activity.' + server;
          const signature = JSON.stringify([id, revision]);
          const previous = lastSeen(key);
          if (!previous) remember(key, signature);
          else if (previous !== signature)
            fields.set(field.key, { kind: 'activity', read: () => remember(key, signature) });
        }
        if (field.type !== 'shop_checklist' && field.type !== 'lesson_editor') continue;
        const key = prefix + field.key;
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
        if (lastSeen(key) !== signature) {
          fields.set(field.key, {
            kind: 'review',
            read() {
              fresh?.read();
              remember(key, signature);
            },
          });
        } else pendingField = field.key;
      }
    }
    if (fields.size || pendingField)
      result.set(panel.id, {
        fields,
        unread: fields.size > 0,
        attention: !!pendingField,
        pendingField,
      });
  }
  return result;
}

export function readWhenVisible(notice: ItemNotice) {
  return (node: HTMLElement) => {
    const message = notice.kind === 'review' ? node.querySelector('[role=status]') : node;
    const page = node.closest('.page-viewport');
    if (!message || !page) return;
    let observer: IntersectionObserver;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observe = () => {
      clearTimeout(timer);
      observer?.disconnect();
      const bounds = page.getBoundingClientRect();
      const header = visiblePageTop(page, bounds) - bounds.top;
      observer = new IntersectionObserver(
        ([entry]) => {
          clearTimeout(timer);
          if (!entry?.isIntersecting || entry.intersectionRatio < 0.25) return;
          // 快速滚过时保留提示，避免还没看清就消失。
          timer = setTimeout(() => {
            observer.disconnect();
            notice.read();
          }, 650);
        },
        { root: page, rootMargin: `-${header}px 0px 0px`, threshold: 0.25 },
      );
      observer.observe(message);
    };
    observe();
    window.addEventListener('resize', observe);
    return () => {
      window.removeEventListener('resize', observe);
      clearTimeout(timer);
      observer.disconnect();
    };
  };
}
