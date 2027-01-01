<script module lang="ts">
  import type { Panel } from '../../../shared/api/types';
  import type { DirectoryEntry } from '../../../shared/ui/SectionDirectory.svelte';

  import type { PanelNotices } from '../notices.svelte';

  export function panelDirectory(
    panels: readonly Panel[],
    anchorPrefix: string,
    notices?: PanelNotices,
  ): DirectoryEntry[] {
    return panels.map((panel, index) => {
      const id = anchorPrefix + panel.id;
      return {
        id,
        label: panel.name,
        unread: notices?.get(panel.id)?.unread,
        attention: notices?.get(panel.id)?.attention,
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
  import { SvelteMap } from 'svelte/reactivity';
  import { useAutoSaveScope } from '../../../shared/utils/auto-save';
  import PanelAccordion from './PanelAccordion.svelte';

  type Props = Omit<
    ComponentProps<typeof PanelAccordion>,
    'panel' | 'open' | 'anchorId' | 'badge'
  > & {
    notices?: PanelNotices;
    panels: Panel[];
    expanded?: SvelteMap<string, boolean>;
    anchorPrefix?: string;
  };
  let { panels, expanded = new SvelteMap(), anchorPrefix, notices, ...cardProps }: Props = $props();
  useAutoSaveScope();
</script>

{#each panels as panel, index (panel.id)}
  {const anchorId = $derived(anchorPrefix ? anchorPrefix + panel.id : undefined)}
  {const openKey = $derived(anchorId ?? panel.id)}
  <PanelAccordion
    {...cardProps}
    {panel}
    {anchorId}
    badge={notices?.get(panel.id)}
    bind:open={() => expanded.get(openKey) ?? index === 0, (value) => expanded.set(openKey, value)}
  />
{/each}
