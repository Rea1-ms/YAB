<script lang="ts">
  import { currencyLabel, toFlagArray } from './shared';
  import { t } from '../../../shared/i18n';
  import type { ShopRow } from '../../../shared/api/types';

  let {
    rows = [],
    value,
    onchange,
  }: {
    rows: ShopRow[];
    value: unknown;
    onchange: (v: number[]) => void;
  } = $props();

  // 值为与 options 下标对齐的 0/1 标志数组
  const flags = $derived(toFlagArray(value, rows.length));

  function toggle(i: number): void {
    const next = [...flags];
    next[i] = next[i] === 1 ? 0 : 1;
    onchange(next);
  }
</script>

<div class="grid">
  {#each rows as row, i (i)}
    <label class="cell">
      <input type="checkbox" checked={flags[i] === 1} onchange={() => toggle(i)} />
      <span class="name">{$t(row.name)}</span>
      <span class="price">{row.price} {$t(currencyLabel(row.currency))}</span>
    </label>
  {/each}
  {#if rows.length === 0}
    <span class="dim">{$t('暂无商品数据')}</span>
  {/if}
</div>

<style>
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr));
    gap: var(--space-2) var(--space-16);
  }
  .cell {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    cursor: pointer;
    font-size: var(--font-size-control);
    padding: var(--space-3) 0;
    min-width: 0;
  }
  .cell input {
    accent-color: var(--accent);
    cursor: pointer;
    flex: none;
  }
  .name {
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .price {
    color: var(--muted);
    font-size: var(--font-size-caption);
    flex: none;
    margin-left: auto;
  }
</style>
