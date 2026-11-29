<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import { useAutoSaveScope } from '../../auto-save';
  import type { Panel } from '../../types';
  import PanelAccordion from './PanelAccordion.svelte';

  type Props = Omit<ComponentProps<typeof PanelAccordion>, 'panel' | 'defaultOpen'> & {
    panels: Panel[];
  };
  let { panels, ...cardProps }: Props = $props();
  useAutoSaveScope();
</script>

{#each panels as panel, index (panel.id)}
  <PanelAccordion {...cardProps} {panel} defaultOpen={index === 0} />
{/each}
