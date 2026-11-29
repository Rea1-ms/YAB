<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import { collapse } from '../motion';
  import Icon from './Icon.svelte';

  let {
    title,
    tip,
    className = '',
    collapsible = true,
    defaultOpen = false,
    open = $bindable(defaultOpen),
    anchorId,
    children,
  }: {
    title: string;
    tip?: string;
    className?: string;
    collapsible?: boolean;
    defaultOpen?: boolean;
    open?: boolean;
    anchorId?: string;
    children: Snippet;
  } = $props();

  const id = $props.id();
</script>

<div class="acc card {className}" id={anchorId} tabindex="-1">
  {#if collapsible}
    <button
      class="head"
      type="button"
      onclick={() => (open = !open)}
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
      <div class="body" {id} transition:collapse>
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
