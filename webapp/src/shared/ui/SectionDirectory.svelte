<script module lang="ts">
  interface DirectoryLink {
    id: string;
    label: string;
  }

  export interface DirectoryEntry extends DirectoryLink {
    groups?: DirectoryLink[];
    defaultOpen?: boolean;
    unread?: boolean;
    attention?: boolean;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import type { SvelteMap } from 'svelte/reactivity';
  import { t } from '../i18n';
  import { scrollBehavior } from '../utils/motion';
  import { pageCardGap } from './layout';

  let {
    entries,
    expanded,
    openOnSelect = false,
  }: {
    entries: readonly DirectoryEntry[];
    expanded: SvelteMap<string, boolean>;
    openOnSelect?: boolean;
  } = $props();

  const anchorIds = $derived(
    entries.flatMap((entry) => [entry.id, ...(entry.groups ?? []).map((group) => group.id)]),
  );
  let currentAnchor = $state('');
  let navigation = 0;

  function anchorScrollTop(page: Element, offset: number, anchor: Element): number {
    const top = page.scrollTop + anchor.getBoundingClientRect().top - offset;
    return Math.max(0, Math.min(top, page.scrollHeight - page.clientHeight));
  }

  function trackDirectory(directory: HTMLElement): (() => void) | undefined {
    const page = directory.closest('.page-viewport');
    const content = page?.querySelector('.section-content');
    const header = page?.querySelector('.section-header');
    if (!page || !content || !header) return;
    const gap = pageCardGap(directory);

    const update = () => {
      const headerBottom = header.getBoundingClientRect().bottom;
      const focused = document.activeElement;
      if (
        focused &&
        anchorIds.includes(focused.id) &&
        focused.getClientRects().length &&
        Math.abs(page.scrollTop - anchorScrollTop(page, headerBottom + gap, focused)) < 1
      ) {
        currentAnchor = focused.id;
        return;
      }

      let visible = anchorIds[0] ?? '';
      let visibleTop = -Infinity;
      for (const id of anchorIds) {
        const anchor = document.getElementById(id);
        if (!anchor?.getClientRects().length) continue;
        const top = anchor.getBoundingClientRect().top;
        if (top <= headerBottom + 36 && top > visibleTop) {
          visible = id;
          visibleTop = top;
        }
      }
      currentAnchor = visible;
    };

    const resize = new ResizeObserver(update);
    resize.observe(content);
    page.addEventListener('scroll', update, { passive: true });
    return () => {
      navigation++;
      resize.disconnect();
      page.removeEventListener('scroll', update);
    };
  }

  async function locate(entry: DirectoryEntry, group?: DirectoryLink): Promise<void> {
    const request = ++navigation;
    const opening =
      (group || openOnSelect || entry.unread || entry.attention) &&
      !(expanded.get(entry.id) ?? entry.defaultOpen);
    if (opening) {
      expanded.set(entry.id, true);
      await tick();
      await new Promise(requestAnimationFrame);
      const body = document.getElementById(entry.id)?.querySelector('.body');
      await Promise.allSettled(body?.getAnimations().map((animation) => animation.finished) ?? []);
    }
    const target = document.getElementById((group ?? entry).id);
    if (request !== navigation || !target?.getClientRects().length) return;
    const page = target.closest('.page-viewport');
    const header = page?.querySelector('.section-header');
    if (!page || !header) return;
    currentAnchor = target.id;
    target.focus({ preventScroll: true });
    const offset = header.getBoundingClientRect().bottom + pageCardGap(target);
    page.scrollTo({
      top: anchorScrollTop(page, offset, target),
      behavior: scrollBehavior(),
    });
  }
</script>

<nav class="section-directory" aria-label={$t('分组目录')} {@attach trackDirectory}>
  <h2>{$t('分组目录')}</h2>
  <ul>
    {#each entries as entry (entry.id)}
      <li>
        <button
          type="button"
          aria-current={currentAnchor === entry.id ? 'location' : undefined}
          class:unread={entry.unread}
          class:attention={!entry.unread && entry.attention}
          aria-describedby={entry.unread
            ? 'new-notice'
            : entry.attention
              ? 'attention-notice'
              : undefined}
          onclick={() => locate(entry)}
        >
          {$t(entry.label)}
        </button>
        {#if entry.groups?.length}
          <ul>
            {#each entry.groups as group (group.id)}
              <li>
                <button
                  type="button"
                  aria-current={currentAnchor === group.id ? 'location' : undefined}
                  onclick={() => locate(entry, group)}
                >
                  {$t(group.label)}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </li>
    {/each}
  </ul>
</nav>

<style>
  .section-directory {
    padding: var(--space-4) 0 var(--space-12);
    border-inline-start: 1px solid var(--border);
  }
  h2 {
    margin: 0 0 var(--space-8) var(--space-12);
    font-size: var(--font-size-body);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  button {
    position: relative;
    width: 100%;
    padding: var(--space-6) var(--space-12);
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: start;
    overflow-wrap: anywhere;
    cursor: pointer;
  }
  ul ul button {
    padding-inline-start: var(--space-24);
    color: var(--muted);
    font-size: var(--font-size-control);
  }
  button:hover {
    background: var(--panel2);
    color: var(--text);
  }
  button[aria-current='location'] {
    color: var(--accent);
    background: var(--active-directory);
  }
  button[aria-current='location']::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 2px;
    background: var(--accent);
  }
  button:focus-visible {
    outline-offset: var(--focus-inset);
  }
</style>
