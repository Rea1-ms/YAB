<script lang="ts" generics="Section extends { id: string; label: string }">
  import type { Snippet } from 'svelte';
  import PageLayout from './PageLayout.svelte';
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

  let page = $state<HTMLDivElement>();
  let selectedId = $state<Section['id']>();
  const active = $derived(sections.find((section) => section.id === selectedId) ?? sections[0]);

  function select(id: Section['id']): void {
    if (id === active?.id) return;
    selectedId = id;
    page?.scrollTo({ top: 0 });
  }
</script>

<PageLayout {title} className="section-page {className}" bind:viewport={page}>
  {#snippet navigation()}
    {#if active}
      <SectionTabs {sections} active={active.id} {label} onselect={select} />
    {/if}
  {/snippet}
  {#each sections as section (section.id)}
    <SectionPanel id={section.id} active={active?.id === section.id}>
      {@render children(section)}
    </SectionPanel>
  {:else}
    {@render empty?.()}
  {/each}
</PageLayout>
