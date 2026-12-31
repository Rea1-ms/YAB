<script lang="ts">
  import { toStringArray } from './shared';
  import { t } from '../../../shared/i18n';

  let {
    id,
    descriptionId,
    value,
    placeholder = '输入后回车添加',
    onchange,
  }: {
    id?: string;
    descriptionId?: string;
    value: unknown;
    placeholder?: string;
    onchange: (v: string[]) => void;
  } = $props();

  const items = $derived(toStringArray(value));
  let input = $state('');

  function add(): void {
    const v = input.trim();
    if (!v) return;
    if (!items.includes(v)) onchange([...items, v]);
    input = '';
  }

  function remove(i: number): void {
    onchange(items.filter((_, idx) => idx !== i));
  }
</script>

<div class="wrap">
  <div class="chips">
    {#each items as item, i (item + i)}
      <span class="chip static">
        {item}
        <button
          class="op"
          type="button"
          title={$t('移除')}
          aria-label={`${$t('移除')} ${item}`}
          onclick={() => remove(i)}
        >
          ×
        </button>
      </span>
    {/each}
    {#if items.length === 0}
      <span class="dim">{$t('暂无条目')}</span>
    {/if}
  </div>
  <input
    class="input"
    {id}
    aria-describedby={descriptionId}
    placeholder={$t(placeholder)}
    bind:value={input}
    onkeydown={(e) => e.key === 'Enter' && !e.isComposing && add()}
  />
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6);
    align-items: center;
  }
</style>
