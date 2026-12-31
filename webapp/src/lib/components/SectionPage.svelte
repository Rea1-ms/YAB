<script module lang="ts">
  import type { DirectoryEntry } from './SectionDirectory.svelte';

  interface PageSection {
    id: string;
    label: string;
    directory?: readonly DirectoryEntry[];
    maxWidth?: number;
  }
</script>

<script lang="ts" generics="Section extends PageSection">
  import { onMount, type Snippet } from 'svelte';
  import { MediaQuery, type SvelteMap } from 'svelte/reactivity';
  import { pageMemory } from '../page-memory';
  import PageLayout from './PageLayout.svelte';
  import SectionDirectory from './SectionDirectory.svelte';
  import SectionPanel from './SectionPanel.svelte';
  import SectionTabs from './SectionTabs.svelte';

  let {
    title,
    className = '',
    sections,
    label,
    responsive = false,
    openOnDirectorySelect = false,
    auxiliary,
    auxiliaryFor,
    empty,
    children,
  }: {
    title: string;
    className?: string;
    sections: readonly Section[];
    label: string;
    responsive?: boolean;
    openOnDirectorySelect?: boolean;
    auxiliary?: Snippet<[Section]>;
    auxiliaryFor?: (section: Section) => boolean;
    empty?: Snippet;
    children: Snippet<[Section, SvelteMap<string, boolean>]>;
  } = $props();

  const memory = pageMemory();
  let selectedId = $state(memory.section);
  const expanded = memory.expanded;
  onMount(() => {
    if (!memory.target) return;
    const target = document.getElementById(memory.target);
    delete memory.target;
    const page = target?.closest('.page-viewport');
    const header = page?.querySelector('.section-header');
    if (!target || !page || !header) return;
    target.focus({ preventScroll: true });
    page.scrollTop +=
      target.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12;
  });
  const active = $derived(sections.find((section) => section.id === selectedId) ?? sections[0]);
  const wideNavigation = new MediaQuery('(min-width: 1280px)');
  const wideAuxiliary = new MediaQuery('(min-width: 1440px)');
  const vertical = $derived(responsive && wideNavigation.current);
  const showAuxiliary = $derived(
    !!(
      active &&
      wideAuxiliary.current &&
      (active.directory?.length || (auxiliary && (auxiliaryFor?.(active) ?? true)))
    ),
  );
  const maxWidth = $derived(
    active?.maxWidth ?? (!responsive || showAuxiliary ? undefined : vertical ? 1180 : 968),
  );

  function select(id: Section['id']): void {
    if (id === active?.id) return;
    memory.section = selectedId = id;
  }
</script>

{#snippet tabs()}
  {#if active}
    <SectionTabs {sections} active={active.id} {label} {vertical} onselect={select} />
  {/if}
{/snippet}

<PageLayout {title} className="section-page {className}" {maxWidth} section={active?.id}>
  {#snippet navigation()}
    {#if !responsive}
      {@render tabs()}
    {/if}
  {/snippet}
  <div class="section-layout" class:responsive class:vertical class:with-auxiliary={showAuxiliary}>
    {#if responsive && active}
      <div class="section-navigation">
        {@render tabs()}
      </div>
    {/if}
    <div class="section-content">
      {#each sections as section (section.id)}
        <SectionPanel id={section.id} active={active?.id === section.id}>
          {@render children(section, expanded)}
        </SectionPanel>
      {:else}
        {@render empty?.()}
      {/each}
    </div>
    {#if showAuxiliary && active}
      <div class="section-auxiliary">
        {#if active.directory?.length}
          {#key active.id}
            <SectionDirectory
              entries={active.directory}
              {expanded}
              openOnSelect={openOnDirectorySelect}
            />
          {/key}
        {:else}
          {@render auxiliary?.(active)}
        {/if}
      </div>
    {/if}
  </div>
</PageLayout>

<style>
  .section-content {
    min-width: 0;
  }
  .responsive {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
  }
  .section-navigation {
    --section-tabs-margin: 0;
    position: sticky;
    top: var(--page-title-height);
    z-index: 1;
    background: var(--bg);
    padding-bottom: 12px;
  }
  .vertical {
    grid-template-columns: 180px minmax(0, 1fr);
    gap: 32px;
  }
  .with-auxiliary {
    grid-template-columns: 180px minmax(0, 1fr) 280px;
  }
  .vertical .section-navigation,
  .section-auxiliary {
    max-height: calc(100dvh - var(--page-title-height) - 12px);
    overflow: auto;
  }
  .vertical .section-navigation {
    padding-bottom: 0;
  }
  .section-auxiliary {
    position: sticky;
    top: var(--page-title-height);
  }
  @media (max-height: 440px) {
    .section-navigation,
    .section-auxiliary {
      position: static;
    }
  }
</style>
