<script lang="ts">
  import { meta } from '../../shared/api/connection';
  import { t } from '../../shared/i18n';
  import { toInt, type EventDraft } from './events';
  let {
    draft = $bindable(),
    busy,
    onsave,
    oncancel,
  }: { draft: EventDraft; busy: boolean; onsave: () => void; oncancel: () => void } = $props();
  const eventNames = $derived($meta?.event_names ?? {});
  function toggleIn(arr: string[], v: string, on: boolean): void {
    const i = arr.indexOf(v);
    if (on && i < 0) arr.push(v);
    if (!on && i >= 0) arr.splice(i, 1);
  }
</script>

{#snippet timeFields(time: number[], name: string)}
  {#each ['时', '分', '秒'] as unit, index (unit)}
    <label class="time-unit">
      <input
        class="input"
        type="number"
        aria-label={`${name} · ${$t(unit)}`}
        min="0"
        max={index === 0 ? 23 : 59}
        value={time[index]}
        oninput={(e) => (time[index] = toInt(e.currentTarget.value))}
      />
      {$t(unit)}
    </label>
  {/each}
{/snippet}

<div class="editor" inert={busy}>
  <div>
    <div class="sec-title">{$t('每日重置 daily_reset（时 / 分 / 秒）')}</div>
    {#each draft.daily_reset as tm, i (i)}
      {const reset = $derived(`${$t('每日重置')} ${i + 1}`)}
      <div class="hms-row">
        {@render timeFields(tm, reset)}
        <button
          class="mini"
          type="button"
          aria-label={`${$t('删除')} · ${reset}`}
          onclick={() => draft.daily_reset.splice(i, 1)}
        >
          {$t('删除')}
        </button>
      </div>
    {/each}
    <button class="mini" type="button" onclick={() => draft.daily_reset.push([0, 0, 0])}>
      {$t('添加时间点')}
    </button>
  </div>

  <div>
    <div class="sec-title">
      {$t('禁用时段 disabled_time_range（开始 — 结束，时 / 分 / 秒）')}
    </div>
    {#each draft.disabled_time_range as rg, i (i)}
      {const range = $derived(`${$t('禁用时段')} ${i + 1}`)}
      <div class="range-row">
        {@render timeFields(rg[0], `${range} · ${$t('开始时间')}`)}
        <span class="dim">—</span>
        {@render timeFields(rg[1], `${range} · ${$t('结束时间')}`)}
        <button
          class="mini"
          type="button"
          aria-label={`${$t('删除')} · ${range}`}
          onclick={() => draft.disabled_time_range.splice(i, 1)}
        >
          {$t('删除')}
        </button>
      </div>
    {/each}
    <button
      class="mini"
      type="button"
      onclick={() =>
        draft.disabled_time_range.push([
          [0, 0, 0],
          [0, 0, 0],
        ])
      }
    >
      {$t('添加时段')}
    </button>
  </div>

  <div class="task-cols">
    <div class="task-col" role="group" aria-label={$t('前置任务 pre_task')}>
      <div class="sec-title">{$t('前置任务 pre_task')}</div>
      {#each Object.entries(eventNames) as [fn, name] (fn)}
        <label class="check">
          <input
            type="checkbox"
            checked={draft.pre_task.includes(fn)}
            onchange={(e) => toggleIn(draft.pre_task, fn, e.currentTarget.checked)}
          />
          {$t(name || fn)} <span class="mono fnname">{fn}</span>
        </label>
      {/each}
    </div>
    <div class="task-col" role="group" aria-label={$t('后续任务 post_task')}>
      <div class="sec-title">{$t('后续任务 post_task')}</div>
      {#each Object.entries(eventNames) as [fn, name] (fn)}
        <label class="check">
          <input
            type="checkbox"
            checked={draft.post_task.includes(fn)}
            onchange={(e) => toggleIn(draft.post_task, fn, e.currentTarget.checked)}
          />
          {$t(name || fn)} <span class="mono fnname">{fn}</span>
        </label>
      {/each}
    </div>
  </div>

  <div class="editor-foot">
    <button class="btn primary" type="button" disabled={busy} onclick={onsave}>
      {$t('保存')}
    </button>
    <button class="btn" type="button" onclick={oncancel}>
      {$t('取消')}
    </button>
  </div>
</div>

<style>
  .editor {
    background: var(--panel2);
    border-bottom: 1px solid var(--border);
    padding: var(--space-14) var(--space-16);
    display: flex;
    flex-direction: column;
    gap: var(--space-16);
  }
  .sec-title {
    font-size: var(--font-size-caption);
    color: var(--muted);
    margin-bottom: var(--space-8);
  }
  .hms-row,
  .range-row {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin-bottom: var(--space-6);
    flex-wrap: wrap;
    font-size: var(--font-size-caption);
    color: var(--muted);
  }
  .time-unit {
    display: inline-flex;
    align-items: center;
    gap: var(--space-6);
  }
  .time-unit .input {
    width: 68px;
    padding: var(--space-4) var(--space-6);
  }
  .task-cols {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: var(--page-card-gap);
  }
  .task-col {
    max-height: 220px;
    overflow: auto;
    min-width: 0;
    padding: var(--space-10) var(--space-12);
    border: var(--control-border);
    border-radius: var(--radius-md);
    background: var(--panel);
  }
  .check {
    display: flex;
    gap: var(--space-6);
    align-items: center;
    padding: var(--space-2) 0;
    cursor: pointer;
    font-size: var(--font-size-control);
  }
  .fnname {
    color: var(--faint);
    font-size: var(--font-size-tiny);
  }
  .editor-foot {
    display: flex;
    gap: var(--space-10);
  }
  @container (max-width: 760px) {
    .editor {
      overflow-wrap: anywhere;
    }
  }
</style>
