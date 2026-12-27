<script module lang="ts">
  import type { Panel } from '../../types';
  import type { DirectoryEntry } from '../SectionDirectory.svelte';

  export function panelDirectory(panels: readonly Panel[], anchorPrefix: string): DirectoryEntry[] {
    return panels.map((panel, index) => {
      const id = anchorPrefix + panel.id;
      return {
        id,
        label: panel.name,
        defaultOpen: index === 0,
        groups: panel.groups.flatMap((group, index) =>
          group.title ? [{ id: id + '-' + index, label: group.title }] : [],
        ),
      };
    });
  }
</script>

<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import type { Review } from '../../notices.svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { useAutoSaveScope } from '../../auto-save';
  import PanelAccordion from './PanelAccordion.svelte';

  type Props = Omit<
    ComponentProps<typeof PanelAccordion>,
    'panel' | 'open' | 'anchorId' | 'review'
  > & {
    reviews?: ReadonlyMap<string, Review>;
    panels: Panel[];
    expanded?: SvelteMap<string, boolean>;
    anchorPrefix?: string;
  };
  let { panels, expanded = new SvelteMap(), anchorPrefix, reviews, ...cardProps }: Props = $props();
  useAutoSaveScope();
</script>

{#each panels as panel, index (panel.id)}
  {@const anchorId = anchorPrefix ? anchorPrefix + panel.id : undefined}
  {@const openKey = anchorId ?? panel.id}
  <PanelAccordion
    {...cardProps}
    {panel}
    {anchorId}
    review={reviews?.get(panel.id)}
    bind:open={() => expanded.get(openKey) ?? index === 0, (value) => expanded.set(openKey, value)}
  />
{/each}
