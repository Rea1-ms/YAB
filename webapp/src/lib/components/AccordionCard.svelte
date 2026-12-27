<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import { collapse, motionDuration } from '../motion';
  import Icon from './Icon.svelte';

  let {
    title,
    tip,
    className = '',
    collapsible = true,
    revealOnOpen = false,
    defaultOpen = false,
    open = $bindable(defaultOpen),
    anchorId,
    children,
  }: {
    title: string;
    tip?: string;
    className?: string;
    collapsible?: boolean;
    revealOnOpen?: boolean;
    defaultOpen?: boolean;
    open?: boolean;
    anchorId?: string;
    children: Snippet;
  } = $props();

  const id = $props.id();
  let openingTop: number | undefined;
  let returnTop: number | undefined;

  function scrollPage(page: Element, top: number): void {
    page.scrollTo({ top, behavior: motionDuration() ? 'smooth' : 'instant' });
  }

  function toggle(button: HTMLButtonElement): void {
    const page = revealOnOpen && button.closest('.page-viewport');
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

    const bar =
      page.querySelector('.section-layout:not(.vertical) .section-navigation') ??
      page.querySelector('.section-header');
    const top =
      bar && getComputedStyle(bar).position === 'sticky'
        ? bar.getBoundingClientRect().bottom
        : viewport.top;
    const distance = Math.min(bounds.bottom - viewport.bottom + 12, bounds.top - top);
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
      aria-controls={open ? id : undefined}
    >
      <span class="heading">
        <span class="name">{$t(title)}</span>
        {#if tip}<span class="tip">{$t(tip)}</span>{/if}
      </span>
      <span class="chevron" class:open><Icon name="chevron" /></span>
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
    scroll-margin-block-start: calc(var(--page-title-height, 0px) + 12px);
  }
  .head,
  .static-heading {
    padding: 13px 16px;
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
    gap: 12px;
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
    gap: 4px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .name {
    font-weight: 650;
  }
  .tip {
    color: var(--muted);
    font-size: 12px;
    line-height: 1.5;
  }
  .body {
    padding: 8px 16px 14px;
    border-top: 1px solid var(--border);
  }
</style>
