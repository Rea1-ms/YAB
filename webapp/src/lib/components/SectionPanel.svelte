<script lang="ts">
  import type { Snippet } from 'svelte';

  let { id, active, children }: { id: string; active: boolean; children: Snippet } = $props();
</script>

<div
  class="section-cards"
  role="tabpanel"
  {id}
  aria-labelledby={id + '-tab'}
  hidden={!active}
  tabindex="0"
>
  {@render children()}
</div>
