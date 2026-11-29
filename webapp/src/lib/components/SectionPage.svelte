<script lang="ts" generics="Section extends { id: string; label: string }">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n';
  import SectionPanel from './SectionPanel.svelte';
  import SectionTabs from './SectionTabs.svelte';

  let {
    title,
    className = '',
    sections,
    label,
    empty,
    children,
  }: {
    title: string;
    className?: string;
    sections: readonly Section[];
    label: string;
    empty?: Snippet;
    children: Snippet<[Section]>;
  } = $props();

  let page: HTMLDivElement;
  let selectedId = $state<Section['id']>();
  const active = $derived(sections.find((section) => section.id === selectedId) ?? sections[0]);

  function select(id: Section['id']): void {
    if (id === active?.id) return;
    selectedId = id;
    page.scrollTop = 0;
  }
</script>

<div class="section-page {className}" bind:this={page}>
  <div class="section-layout">
    <header class="section-header">
      <h1>{$t(title)}</h1>
      {#if active}
        <SectionTabs {sections} active={active.id} {label} onselect={select} />
      {/if}
    </header>
    {#each sections as section (section.id)}
      <SectionPanel id={section.id} active={active?.id === section.id}>
        {@render children(section)}
      </SectionPanel>
    {:else}
      {@render empty?.()}
    {/each}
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
