<script lang="ts">
  import type { Snippet } from 'svelte';

  let { id, active, children }: { id: string; active: boolean; children: Snippet } = $props();
  // 首次选中再创建，切换分类时保留输入和展开状态。
  let visited = $state(false);
  $effect(() => {
    if (active) visited = true;
  });
</script>

<div
  class="section-cards"
  role="tabpanel"
  {id}
  aria-labelledby={id + '-tab'}
  hidden={!active}
  tabindex="0"
>
  {#if active || visited}{@render children()}{/if}
</div>
