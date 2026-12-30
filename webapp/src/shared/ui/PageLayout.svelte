<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import { pageMemory, rememberPosition } from '../utils/page-memory';
  import { assistInputs } from '../utils/input-behavior';
  import { pageWidths } from './layout';

  let {
    title,
    className = '',
    wide = false,
    maxWidth = pageWidths.default,
    fill = false,
    section = '',
    actions,
    navigation,
    children,
  }: {
    title?: string;
    className?: string;
    wide?: boolean;
    maxWidth?: number;
    fill?: boolean;
    section?: string;
    actions?: Snippet;
    navigation?: Snippet;
    children: Snippet;
  } = $props();
  const memory = pageMemory();
</script>

<div
  class="page-viewport {className}"
  {@attach assistInputs}
  {@attach (page) => rememberPosition(page, memory.offsets, section)}
>
  <div
    class="page-layout"
    class:wide
    class:fill
    class:with-title={!!title}
    style:--page-max-width={maxWidth + 'px'}
  >
    {#if title}
      <header class="section-header" class:with-actions={!!actions}>
        <h1>{$t(title)}</h1>
        {@render actions?.()}
        {@render navigation?.()}
      </header>
    {/if}
    {@render children()}
  </div>
</div>

<style>
  .page-viewport {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: auto;
    scrollbar-gutter: stable;
  }
  .page-layout {
    --page-title-height: calc(var(--page-padding) + var(--line-page) + var(--page-card-gap));
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    min-height: 100%;
    width: min(100%, var(--page-max-width));
    margin-inline: auto;
    padding: var(--page-padding);
  }
  .page-layout.with-title {
    padding-block-start: 0;
  }
  .page-layout.wide {
    width: 100%;
  }
  .page-layout.fill {
    height: 100%;
  }
  .section-header {
    position: var(--page-header-position);
    top: 0;
    z-index: 2;
    background: var(--bg);
    padding: var(--page-padding) 0 var(--page-card-gap);
  }
  .with-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    flex-wrap: wrap;
  }
  .section-header h1 {
    margin: 0;
    font-size: var(--font-size-page);
    font-weight: var(--weight-strong);
    line-height: var(--line-page);
  }
  @media (prefers-reduced-motion: no-preference) {
    .page-layout {
      animation: page-enter var(--duration-normal) var(--ease-page);
    }
  }
  @keyframes page-enter {
    from {
      opacity: 0.55;
      transform: translateY(4px);
    }
  }
</style>
