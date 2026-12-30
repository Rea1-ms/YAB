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

  // 当前值即有序优先级（空串/缺失视为空列表），保存一律存 string[]
  const current = $derived(toStringArray(value));
  const remaining = $derived(options.filter((o) => !current.includes(o)));

  function move(i: number, delta: number): void {
    const j = i + delta;
    if (j < 0 || j >= current.length) return;
    const next = [...current];
    [next[i], next[j]] = [next[j], next[i]];
    onchange(next);
  }

  function remove(i: number): void {
    onchange(current.filter((_, idx) => idx !== i));
  }

  function add(item: string): void {
    onchange([...current, item]);
  }
</script>

<div class="wrap">
  <div class="chips">
    {#each current as item, i (item + i)}
      <span class="chip static">
        <span class="idx">{i + 1}</span>
        {$t(item)}
        <button
          class="op"
          type="button"
          title={$t('上移')}
          aria-label={`${$t('上移')} ${$t(item)}`}
          disabled={i === 0}
          onclick={() => move(i, -1)}
        >
          ↑
        </button>
        <button
          class="op"
          type="button"
          title={$t('下移')}
          aria-label={`${$t('下移')} ${$t(item)}`}
          disabled={i === current.length - 1}
          onclick={() => move(i, 1)}
        >
          ↓
        </button>
        <button
          class="op"
          type="button"
          title={$t('移除')}
          aria-label={`${$t('移除')} ${$t(item)}`}
          onclick={() => remove(i)}
        >
          ×
        </button>
      </span>
    {/each}
    {#if current.length === 0}
      <span class="dim">{$t('尚未设置优先级')}</span>
    {/if}
  </div>
  {#if remaining.length > 0}
    <div class="add-row">
      <span class="dim">{$t('可添加：')}</span>
      {#each remaining as item (item)}
        <button class="chip" type="button" title={$t('点击添加')} onclick={() => add(item)}>
          + {$t(item)}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }
  .chips,
  .add-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6);
    align-items: center;
  }
  .idx {
    color: var(--muted);
    font-size: var(--font-size-caption);
  }
  .op:hover:not(:disabled) {
    color: var(--accent);
  }
  .op:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
</style>
