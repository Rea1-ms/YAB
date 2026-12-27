<script lang="ts">
  import { MediaQuery, SvelteSet } from 'svelte/reactivity';
  import { api } from '../api';
  import { getDirStores, meta, setEventEnabled } from '../stores';
  import { toast } from '../toast';
  import { t, tNow } from '../i18n';
  import DateTimePicker from './DateTimePicker.svelte';
  import Switch from './Switch.svelte';
  import Icon from './Icon.svelte';
  import { collapse } from '../motion';
  import type { EventItem, Hms } from '../types';

  import { readWhenVisible, type ItemNotice } from '../notices.svelte';
  let { dir, tasks }: { dir: string; tasks: ReadonlyMap<string, ItemNotice> } = $props();
  // dir 由外层 {#key dir} 保证变化时重挂载，初始化读取即最终值
  // svelte-ignore state_referenced_locally
  const { events: eventStore } = getDirStores(dir);

  interface EventDraft {
    daily_reset: Hms[];
    disabled_time_range: [Hms, Hms][];
    pre_task: string[];
    post_task: string[];
  }

  let expanded = $state<string | null>(null);
  let drafts = $state<Record<string, EventDraft>>({});
  const pending = new SvelteSet<string>();
  let batching = $state(false);
  const batchDisabled = $derived(batching || pending.size > 0 || !$eventStore?.length);

  async function updateRow(fn: string, request: () => Promise<unknown>): Promise<void> {
    if (batching || pending.has(fn)) return;
    pending.add(fn);
    try {
      await request();
    } finally {
      pending.delete(fn);
    }
  }

  const scheduleId = $props.id();
  const eventNames = $derived($meta?.event_names ?? {});
  const showFunction = new MediaQuery('(min-width: 1280px)');
  const columnCount = $derived(showFunction.current ? 7 : 6);

  function makeDraft(it: EventItem): EventDraft {
    const hms = (t: unknown): Hms => {
      const a = Array.isArray(t) ? t : [];
      return [toInt(a[0]), toInt(a[1]), toInt(a[2])];
    };
    return {
      daily_reset: (it.daily_reset ?? []).map(hms),
      disabled_time_range: (it.disabled_time_range ?? []).map((r) => {
        const pair = Array.isArray(r) ? r : [];
        return [hms(pair[0]), hms(pair[1])];
      }),
      pre_task: [...(it.pre_task ?? [])],
      post_task: [...(it.post_task ?? [])],
    };
  }

  function toggleRow(fn: string, it: EventItem): void {
    if (expanded === fn) {
      expanded = null;
      return;
    }
    drafts[fn] = makeDraft(it);
    expanded = fn;
  }

  function toInt(x: unknown): number {
    const n = Math.floor(Number(x));
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  }

  function focusToggle(fn: string): void {
    const editor = document.getElementById(scheduleId + '-editor-' + fn);
    if (editor?.contains(document.activeElement))
      document.getElementById(scheduleId + '-toggle-' + fn)?.focus();
  }

  function closeEditor(fn: string): void {
    if (expanded !== fn) return;
    focusToggle(fn);
    expanded = null;
  }

  async function saveDraft(fn: string, draft: EventDraft): Promise<void> {
    focusToggle(fn);
    const r = await api.schedule.set(dir, fn, {
      daily_reset: draft.daily_reset.map((t) => [toInt(t[0]), toInt(t[1]), toInt(t[2])] as Hms),
      disabled_time_range: draft.disabled_time_range.map(
        (rg) =>
          [
            [toInt(rg[0][0]), toInt(rg[0][1]), toInt(rg[0][2])],
            [toInt(rg[1][0]), toInt(rg[1][1]), toInt(rg[1][2])],
          ] as [Hms, Hms],
      ),
      pre_task: [...draft.pre_task],
      post_task: [...draft.post_task],
    });
    if (r !== undefined) {
      toast(
        'success',
        tNow()('已保存「{0}」').replace('{0}', () => fn),
      );
      if (drafts[fn] === draft) closeEditor(fn);
    }
  }

  function toggleIn(arr: string[], v: string, on: boolean): void {
    const i = arr.indexOf(v);
    if (on && i < 0) arr.push(v);
    if (!on && i >= 0) arr.splice(i, 1);
  }

  async function runBatch(action: 'enable' | 'disable' | 'refresh'): Promise<void> {
    if (batchDisabled) return;
    batching = true;
    try {
      if (action === 'refresh') await api.schedule.refreshAll(dir);
      else await api.schedule.enableAll(dir, action === 'enable');
    } finally {
      batching = false;
    }
  }

  function pad(n: number): string {
    return String(n).padStart(2, '0');
  }

  function toLocalInput(epoch: number): string {
    if (!Number.isFinite(epoch) || epoch <= 0) return '';
    const d = new Date(epoch * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function saveNextTick(it: EventItem, value: string): Promise<void> {
    const t0 = new Date(value).getTime();
    if (Number.isNaN(t0)) {
      toast('error', tNow()('时间格式无效'));
      return;
    }
    await api.schedule.set(dir, it.func_name, { next_tick: Math.floor(t0 / 1000) });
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

<div class="toolbar">
  <button class="btn" type="button" disabled={batchDisabled} onclick={() => runBatch('enable')}>
    {$t('全部启用')}
  </button>
  <button class="btn" type="button" disabled={batchDisabled} onclick={() => runBatch('disable')}>
    {$t('全部禁用')}
  </button>
  <button class="btn" type="button" disabled={batchDisabled} onclick={() => runBatch('refresh')}>
    {$t('刷新执行时间')}
  </button>
  <span class="dim">
    {$t('共 {0} 个事件').replace('{0}', () => String($eventStore?.length ?? 0))}
  </span>
</div>

<div class="card table-wrap">
  <table class="table">
    <thead>
      <tr>
        <th scope="col">{$t('启用')}</th>
        <th scope="col" class="event-name">{$t('事件名')}</th>
        {#if showFunction.current}
          <th scope="col" class="function-name">{$t('函数名')}</th>
        {/if}
        <th scope="col">{$t('下次执行')}</th>
        <th scope="col" class="numeric">{$t('优先级')}</th>
        <th scope="col" class="numeric">{$t('间隔（秒）')}</th>
        <th></th>
      </tr>
    </thead>
    <tbody>
      {#each $eventStore ?? [] as it (it.func_name)}
        {@const draft = drafts[it.func_name]}
        {@const busy = batching || pending.has(it.func_name)}
        {@const isOpen = expanded === it.func_name}
        {@const toggleId = scheduleId + '-toggle-' + it.func_name}
        {@const editorId = scheduleId + '-editor-' + it.func_name}
        {@const task = $t(it.event_name || it.func_name)}
        {@const notice = tasks.get(it.func_name)}
        <tr>
          <td>
            <Switch
              id={toggleId + '-enabled'}
              label={`${$t('启用')} · ${task}`}
              checked={it.enabled}
              disabled={busy}
              onchange={(v) => updateRow(it.func_name, () => setEventEnabled(dir, it.func_name, v))}
            />
          </td>
          <td class="task-name">
            <label
              class="switch-label"
              class:unread={!!notice}
              {@attach notice ? readWhenVisible(notice) : undefined}
              for={toggleId + '-enabled'}
            >
              {task}
            </label>
          </td>
          {#if showFunction.current}
            <td class="function-name mono">{it.func_name}</td>
          {/if}
          <td class="next-run">
            <span class="compact-label" aria-hidden="true">{$t('下次执行')}</span>
            <DateTimePicker
              label={`${$t('下次执行')} · ${task}`}
              value={toLocalInput(it.next_tick)}
              disabled={busy}
              oncommit={(value) => updateRow(it.func_name, () => saveNextTick(it, value))}
            />
          </td>
          <td class="numeric">
            <span class="compact-label" aria-hidden="true">{$t('优先级')}</span>{it.priority}
          </td>
          <td class="numeric">
            <span class="compact-label" aria-hidden="true">{$t('间隔（秒）')}</span>{it.interval}
          </td>
          <td class="edit-action">
            <button
              id={toggleId}
              class="mini editor-toggle"
              type="button"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? $t('收起') : $t('展开编辑')} · ${task}`}
              aria-controls={isOpen ? editorId : undefined}
              onclick={() => toggleRow(it.func_name, it)}
            >
              <span class="chevron" class:open={isOpen}><Icon name="chevron" size={13} /></span>
              {isOpen ? $t('收起') : $t('展开编辑')}
            </button>
          </td>
        </tr>
        {#if isOpen && draft}
          <tr>
            <td colspan={columnCount} class="editor-cell">
              <div id={editorId} class="editor-motion" transition:collapse>
                <div class="editor" inert={pending.has(it.func_name)}>
                  <div>
                    <div class="sec-title">{$t('每日重置 daily_reset（时 / 分 / 秒）')}</div>
                    {#each draft.daily_reset as tm, i (i)}
                      {@const reset = `${$t('每日重置')} ${i + 1}`}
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
                    <button
                      class="mini"
                      type="button"
                      onclick={() => draft.daily_reset.push([0, 0, 0])}
                    >
                      {$t('添加时间点')}
                    </button>
                  </div>

                  <div>
                    <div class="sec-title">
                      {$t('禁用时段 disabled_time_range（开始 — 结束，时 / 分 / 秒）')}
                    </div>
                    {#each draft.disabled_time_range as rg, i (i)}
                      {@const range = `${$t('禁用时段')} ${i + 1}`}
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
                        ])}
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
                    <button
                      class="btn primary"
                      type="button"
                      disabled={busy}
                      onclick={() => updateRow(it.func_name, () => saveDraft(it.func_name, draft))}
                    >
                      {$t('保存')}
                    </button>
                    <button class="btn" type="button" onclick={() => closeEditor(it.func_name)}>
                      {$t('取消')}
                    </button>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        {/if}
      {/each}
      {#if !$eventStore?.length}
        <tr>
          <td colspan={columnCount} class="dim empty">{$t('暂无事件数据')}</td>
        </tr>
      {/if}
    </tbody>
  </table>
</div>

<style>
  .toolbar {
    display: flex;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
  }
  .table-wrap {
    container-type: inline-size;
    overflow: auto;
  }
  .compact-label {
    display: none;
  }
  .event-name {
    width: 100%;
    min-width: 9em;
  }
  .event-name:has(+ .function-name) {
    width: 32%;
  }
  .function-name {
    width: 26%;
    overflow-wrap: anywhere;
  }
  td.function-name {
    color: var(--muted);
  }
  .table .numeric {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  .editor-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .table .editor-cell {
    padding: 0;
    border-bottom: 0;
  }
  .editor {
    background: var(--panel2);
    border-bottom: 1px solid var(--border);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .sec-title {
    font-size: 12px;
    color: var(--muted);
    margin-bottom: 8px;
  }
  .hms-row,
  .range-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
  }
  .time-unit {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .time-unit .input {
    width: 68px;
    padding: 4px 6px;
  }
  .task-cols {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
    gap: 12px;
  }
  .task-col {
    max-height: 220px;
    overflow: auto;
    min-width: 0;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--panel);
  }
  .check {
    display: flex;
    gap: 6px;
    align-items: center;
    padding: 2px 0;
    cursor: pointer;
    font-size: 13px;
  }
  .fnname {
    color: var(--faint);
    font-size: 11px;
  }
  .editor-foot {
    display: flex;
    gap: 10px;
  }
  .empty {
    text-align: center;
    padding: 20px;
  }
  @container (max-width: 760px) {
    .table,
    tbody,
    tr:has(.editor-cell),
    .table .editor-cell {
      display: block;
    }
    thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    tr:has(.task-name) {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      align-items: center;
      padding: 14px 16px;
      border-bottom: 1px solid var(--border);
    }
    .table tr:has(.task-name) td {
      padding: 0;
      border: 0;
      overflow-wrap: anywhere;
    }
    .table tbody tr:hover td:not(.editor-cell) {
      background: transparent;
    }
    .task-name {
      grid-area: 1 / 1;
      font-weight: 600;
    }
    .next-run,
    .function-name {
      grid-column: 1 / -1;
      width: auto;
    }
    .next-run,
    .table .numeric {
      display: flex;
      align-items: center;
      gap: 4px 8px;
      flex-wrap: wrap;
    }
    .next-run {
      justify-content: space-between;
    }
    .table .numeric {
      grid-column: 1;
    }
    tr:has(.task-name) > td:first-child,
    .edit-action {
      grid-column: 2;
      justify-self: end;
    }
    .edit-action {
      grid-row: 3 / 5;
    }
    .compact-label {
      display: inline;
      color: var(--muted);
      font-size: 12px;
    }
    .editor {
      overflow-wrap: anywhere;
    }
  }
</style>
