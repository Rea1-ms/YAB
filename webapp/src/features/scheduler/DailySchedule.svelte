<script lang="ts">
  import { sectionBreakpoints } from '../../shared/ui/layout';
  import { MediaQuery, SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { getEvents } from './state';
  import { toast } from '../../shared/utils/toast';
  import { t, tNow } from '../../shared/i18n';
  import DateTimePicker from '../../shared/ui/DateTimePicker.svelte';
  import ConflictPanel from '../../shared/ui/ConflictPanel.svelte';
  import Switch from '../../shared/ui/Switch.svelte';
  import Icon from '../../shared/ui/Icon.svelte';
  import ScheduleEditor from './ScheduleEditor.svelte';
  import { collapse } from '../../shared/utils/motion';
  import type { EventItem } from '../../shared/api/types';
  import { makeDraft, setEnabled } from './events';
  import { scheduleDraft, type ScheduleDraft, type BatchAction } from './drafts';
  import { saveEvent, saveBatch } from './save';
  import { readWhenVisible, type ItemNotice } from '../profile/notices.svelte';
  let { dir, tasks }: { dir: string; tasks: ReadonlyMap<string, ItemNotice> } = $props();
  // dir 由外层 {#key dir} 保证变化时重挂载
  // svelte-ignore state_referenced_locally
  const eventStore = getEvents(dir);
  // svelte-ignore state_referenced_locally
  const session = scheduleDraft(dir, () => {
    const draftState = $state<ScheduleDraft>({
      expanded: null,
      drafts: {},
      pending: new SvelteSet<string>(),
      batching: false,
      decisions: [],
    });
    return draftState;
  });
  const { drafts, pending } = session;
  const decision = $derived(session.decisions[0]);
  const batchDisabled = $derived(session.batching || pending.size > 0 || !$eventStore?.length);
  const scheduleId = $props.id();
  const showFunction = new MediaQuery(sectionBreakpoints.navigation);
  const columnCount = $derived(showFunction.current ? 7 : 6);
  const pickerBases = new SvelteMap<string, EventItem>();

  // 弹层打开后任务可能被推送替换，提交时仍以打开时的执行时间为准。
  function trackPicker(node: HTMLElement, item: () => EventItem) {
    const opening = (event: Event) => {
      if ((event as ToggleEvent).newState === 'open') {
        const row = item();
        pickerBases.set(row.func_name, row);
      }
    };
    node.addEventListener('beforetoggle', opening, true);
    return () => node.removeEventListener('beforetoggle', opening, true);
  }

  async function updateRow(fn: string, request: () => Promise<unknown>): Promise<void> {
    if (session.batching || pending.has(fn)) return;
    pending.add(fn);
    try {
      await request();
    } finally {
      pending.delete(fn);
    }
  }

  function toggleRow(it: EventItem): void {
    const fn = it.func_name;
    if (session.expanded === fn) {
      session.expanded = null;
      return;
    }
    drafts[fn] ??= { base: it, mine: makeDraft(it) };
    session.expanded = fn;
  }

  function focusToggle(fn: string): void {
    const editor = document.getElementById(scheduleId + '-editor-' + fn);
    if (editor?.contains(document.activeElement))
      document.getElementById(scheduleId + '-toggle-' + fn)?.focus();
  }

  function closeEditor(fn: string): void {
    delete drafts[fn];
    if (session.expanded !== fn) return;
    focusToggle(fn);
    session.expanded = null;
  }

  async function saveDraft(fn: string): Promise<void> {
    focusToggle(fn);
    const draft = drafts[fn];
    const result = await saveEvent(dir, session, draft.base, makeDraft(draft.mine), () =>
      closeEditor(fn),
    );
    if (result === null) {
      toast(
        'success',
        tNow()('已保存「{0}」').replace('{0}', () => fn),
      );
      closeEditor(fn);
    }
  }

  async function runBatch(action: BatchAction): Promise<void> {
    if (batchDisabled || !$eventStore) return;
    session.batching = true;
    try {
      await saveBatch(dir, session, $eventStore, action);
    } finally {
      session.batching = false;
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

  function compareTime(key: string, value: unknown) {
    if (key.endsWith('next_tick') && typeof value === 'number')
      return toLocalInput(value).replace('T', ' ') || '—';
    if (!Array.isArray(value)) return value;
    if (!value.length) return '—';
    const time = (parts: number[]) => parts.map(pad).join(':');
    if (key === 'daily_reset') return value.map(time).join(', ');
    if (key === 'disabled_time_range')
      return value.map((range) => range.map(time).join(' – ')).join(', ');
    return value.join(', ');
  }
  const conflictLabels: Record<string, string> = {
    daily_reset: '每日重置',
    disabled_time_range: '禁用时段',
    pre_task: '前置任务 pre_task',
    post_task: '后续任务 post_task',
    next_tick: '下次执行',
    enabled: '启用',
  };
  async function saveNextTick(it: EventItem, value: string): Promise<void> {
    const t0 = new Date(value).getTime();
    if (Number.isNaN(t0)) {
      toast('error', tNow()('时间格式无效'));
      return;
    }
    await saveEvent(dir, session, pickerBases.get(it.func_name) ?? it, {
      next_tick: Math.floor(t0 / 1000),
    });
  }
</script>

{#if decision}
  <ConflictPanel
    {dir}
    title={
      decision.task
        ? $t(decision.task) + ' · ' + $t('调度已在其他地方修改')
        : $t('调度已在其他地方修改')
    }
    rows={decision.rows.map(({ key, base, latest, mine }) => ({
      key: $t(conflictLabels[key] ?? key),
      base: compareTime(key, base),
      latest: compareTime(key, latest),
      mine: compareTime(key, mine),
    }))}
    canKeep={decision.canKeep}
    onresolve={(keep) => session.decisions.shift()?.resolve(keep)}
  />
{/if}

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
        {const draft = $derived(drafts[it.func_name])}
        {const busy = $derived(session.batching || pending.has(it.func_name))}
        {const isOpen = $derived(session.expanded === it.func_name)}
        {const toggleId = $derived(scheduleId + '-toggle-' + it.func_name)}
        {const editorId = $derived(scheduleId + '-editor-' + it.func_name)}
        {const task = $derived($t(it.event_name || it.func_name))}
        {const notice = $derived(tasks.get(it.func_name))}
        <tr>
          <td>
            <Switch
              id={toggleId + '-enabled'}
              label={`${$t('启用')} · ${task}`}
              checked={it.enabled}
              disabled={busy}
              onchange={(enabled) =>
                updateRow(it.func_name, () =>
                  setEnabled(eventStore, it, enabled, (patch) =>
                    saveEvent(dir, session, it, patch),
                  ),
                )
              }
            />
          </td>
          <td class="task-name">
            <label
              class={['switch-label', { unread: !!notice }]}
              {@attach notice ? readWhenVisible(notice) : undefined}
              for={toggleId + '-enabled'}
            >
              {task}
            </label>
          </td>
          {#if showFunction.current}
            <td class="function-name mono">{it.func_name}</td>
          {/if}
          <td class="next-run" {@attach (node) => trackPicker(node, () => it)}>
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
              onclick={() => toggleRow(it)}
            >
              <span class={['chevron', { open: isOpen }]}><Icon name="chevron" size={13} /></span>
              {isOpen ? $t('收起') : $t('展开编辑')}
            </button>
          </td>
        </tr>
        {#if isOpen && draft}
          <tr>
            <td colspan={columnCount} class="editor-cell">
              <div id={editorId} class="editor-motion" transition:collapse>
                <ScheduleEditor
                  bind:draft={draft.mine}
                  {busy}
                  onsave={() => updateRow(it.func_name, () => saveDraft(it.func_name))}
                  oncancel={() => closeEditor(it.func_name)}
                />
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
    gap: var(--space-10);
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
    gap: var(--space-5);
    white-space: nowrap;
  }
  .table .editor-cell {
    padding: 0;
    border-bottom: 0;
  }
  .empty {
    text-align: center;
    padding: var(--space-20);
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
      gap: var(--space-10);
      align-items: center;
      padding: var(--space-14) var(--space-16);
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
      font-weight: var(--weight-semibold);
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
      gap: var(--space-4) var(--space-8);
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
      font-size: var(--font-size-caption);
    }
  }
</style>
