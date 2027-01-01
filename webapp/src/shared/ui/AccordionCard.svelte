<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import { collapse, scrollBehavior } from '../utils/motion';
  import { pageCardGap } from './layout';
  import { visiblePageTop } from '../utils/input-behavior';
  import Icon from './Icon.svelte';

  let {
    title,
    tip,
    className = '',
    collapsible = true,
    defaultOpen = false,
    open = $bindable(defaultOpen),
    anchorId,
    unread = false,
    attention = false,
    children,
  }: {
    title: string;
    tip?: string;
    className?: string;
    collapsible?: boolean;
    defaultOpen?: boolean;
    open?: boolean;
    anchorId?: string;
    unread?: boolean;
    attention?: boolean;
    children: Snippet;
  } = $props();

  const id = $props.id();
  let openingTop: number | undefined;
  let returnTop: number | undefined;

  function scrollPage(page: Element, top: number): void {
    page.scrollTo({ top, behavior: scrollBehavior() });
  }

  function toggle(button: HTMLButtonElement): void {
    const page = button.closest('.page-viewport');
    if (page) {
      openingTop = open ? undefined : page.scrollTop;
      if (open && returnTop !== undefined) scrollPage(page, returnTop);
      returnTop = undefined;
    }
    open = !open;
  }

  function reveal(body: HTMLElement): void {
    const before = openingTop;
    openingTop = undefined;
    const card = body.parentElement;
    if (before === undefined || !card?.getClientRects().length) return;
    const page = card.closest('.page-viewport');
    // 展开动画期间用户已滚动时，保留用户选择的位置。
    if (!page || page.scrollTop !== before) return;
    const bounds = card.getBoundingClientRect();
    const viewport = page.getBoundingClientRect();
    if (bounds.bottom <= viewport.bottom) return;

    const top = visiblePageTop(page, viewport);
    const distance = Math.min(
      bounds.bottom - viewport.bottom + pageCardGap(card),
      bounds.top - top,
    );
    if (distance <= 0) return;
    returnTop = before;
    scrollPage(page, before + distance);
  }
</script>

<div class="acc card {className}" id={anchorId} tabindex="-1">
  {#if collapsible}
    <button
      class="head"
      type="button"
      onclick={(event) => toggle(event.currentTarget)}
      aria-expanded={open}
      aria-describedby={unread ? 'new-notice' : attention ? 'attention-notice' : undefined}
      aria-controls={open ? id : undefined}
    >
      <span class="heading">
        <span class={['name', { unread, attention: !unread && attention }]}>{$t(title)}</span>
        {#if tip}<span class="tip">{$t(tip)}</span>{/if}
      </span>
      <span class={['chevron', { open }]}><Icon name="chevron" /></span>
    </button>
    {#if open}
      <div
        class="body"
        {id}
        transition:collapse
        onintroend={(event) => reveal(event.currentTarget)}
      >
        {@render children()}
      </div>
    {/if}
  {:else}
    <header class="heading static-heading">
      <h2 class="name">{$t(title)}</h2>
      {#if tip}<p class="tip">{$t(tip)}</p>{/if}
    </header>
    <div class="body">
      {@render children()}
    </div>
  {/if}
</div>

<style>
  .acc {
    overflow: hidden;
  }
  .acc[id] {
    scroll-margin-block-start: calc(var(--page-title-height, 0px) + var(--page-card-gap));
  }
  .head,
  .static-heading {
    padding: var(--space-13) var(--space-16);
  }
  .static-heading :is(h2, p) {
    margin: 0;
  }
  .static-heading h2 {
    font-size: inherit;
  }
  .head {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
    background: none;
    border: none;
    cursor: pointer;
    color: var(--text);
    font: inherit;
    text-align: start;
  }
  .head:hover {
    background: var(--panel2);
  }
  .head:focus-visible {
    outline-offset: -3px;
  }
  .head .chevron {
    color: var(--muted);
  }
  .heading {
    display: grid;
    gap: var(--space-4);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .name {
    font-weight: var(--weight-strong);
  }
  .tip {
    color: var(--muted);
    font-size: var(--font-size-caption);
    line-height: var(--line-body);
  }
  .body {
    padding: var(--space-8) var(--space-16) var(--space-14);
    border-top: 1px solid var(--border);
  }
</style>
