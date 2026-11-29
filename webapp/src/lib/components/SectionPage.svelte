<script lang="ts" generics="Id extends string">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import SectionTabs from './SectionTabs.svelte';

  let {
    title,
    className = '',
    sections,
    active,
    label,
    onselect,
    actions,
    children,
  }: {
    title: string;
    className?: string;
    sections: readonly { id: Id; label: string }[];
    active: Id | '';
    label: string;
    onselect: (id: Id) => void;
    actions?: Snippet;
    children: Snippet;
  } = $props();

  let page: HTMLDivElement;

  function select(id: Id): void {
    if (id === active) return;
    onselect(id);
    page.scrollTop = 0;
  }
</script>

<div class="section-page {className}" bind:this={page}>
  <div class="section-layout">
    <header class="section-header">
      <div class="section-title-row">
        <h1>{$t(title)}</h1>
        {@render actions?.()}
      </div>
      {#if sections.length}
        <SectionTabs {sections} {active} {label} onselect={select} />
      {/if}
    </header>
    {@render children()}
  </div>
</div>

<style>
  .section-page {
    flex: 1;
    min-width: 0;
    overflow: auto;
    scrollbar-gutter: stable;
  }
  .section-layout {
    width: min(100%, 824px);
    margin-inline: auto;
    padding: 0 clamp(12px, 3vw, 24px) 32px;
  }
  .section-header {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--bg);
    padding: 20px 0 12px;
  }
  .section-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .section-header h1 {
    margin: 0;
    font-size: 23px;
    font-weight: 650;
  }
  @media (max-width: 620px) {
    .section-header {
      padding-top: 12px;
    }
  }
</style>
