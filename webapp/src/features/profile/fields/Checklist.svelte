<script lang="ts">
  import { toStringArray } from './shared';
  import { t } from '../../../shared/i18n';

  let {
    options = [],
    value,
    onchange,
  }: {
    options: string[];
    value: unknown;
    onchange: (v: string[]) => void;
  } = $props();

  const selected = $derived(new Set(toStringArray(value)));

  function toggle(item: string): void {
    const checked = !selected.has(item);
    // 按选项顺序输出，保持稳定
    onchange(options.filter((option) => (option === item ? checked : selected.has(option))));
  }
</script>

<div class="grid">
  {#each options as opt (opt)}
    <label class="cell">
      <input type="checkbox" checked={selected.has(opt)} onchange={() => toggle(opt)} />
      <span class="name">{$t(opt)}</span>
    </label>
  {/each}
  {#if options.length === 0}
    <span class="dim">{$t('暂无可选项')}</span>
  {/if}
</div>

<style>
  .grid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-14);
  }
  .cell {
    display: inline-flex;
    align-items: center;
    gap: var(--space-6);
    cursor: pointer;
    font-size: var(--font-size-control);
    padding: var(--space-3) 0;
  }
  .cell input {
    accent-color: var(--accent);
    cursor: pointer;
  }
  .name {
    color: var(--text);
  }
</style>
