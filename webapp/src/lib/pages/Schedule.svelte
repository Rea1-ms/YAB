<script lang="ts">
  import { api } from '../api';
  import { getDirStores, meta, setEventEnabled } from '../stores';
  import { toast } from '../toast';
  import { t, tNow } from '../i18n';
  import Switch from '../components/Switch.svelte';
  import Icon from '../components/Icon.svelte';
  import { collapse } from '../motion';
  import type { EventItem, Hms } from '../types';

  let { dir }: { dir: string } = $props();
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

  const scheduleId = $props.id();
  const eventNames = $derived($meta?.event_names ?? {});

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

  function closeEditor(fn: string): void {
    if (expanded !== fn) return;
    const editor = document.getElementById(scheduleId + '-editor-' + fn);
    if (editor?.contains(document.activeElement))
      document.getElementById(scheduleId + '-toggle-' + fn)?.focus();
    expanded = null;
  }

  async function saveDraft(fn: string, draft: EventDraft): Promise<void> {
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

  function enableAll(enabled: boolean): void {
    void api.schedule.enableAll(dir, enabled);
  }

  function refreshAll(): void {
    void api.schedule.refreshAll(dir);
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

<div class="page">
  <div class="toolbar">
    <button class="btn" type="button" onclick={() => enableAll(true)}>{$t('全部启用')}</button>
    <button class="btn" type="button" onclick={() => enableAll(false)}>{$t('全部禁用')}</button>
    <button class="btn" type="button" onclick={refreshAll}>{$t('刷新执行时间')}</button>
    <span class="dim">
      {$t('共 {0} 个事件').replace('{0}', () => String($eventStore?.length ?? 0))}
    </span>
  </div>

  <div class="card table-wrap">
    <table class="table">
      <thead>
        <tr>
          <th>{$t('启用')}</th>
          <th>{$t('事件名')}</th>
          <th>{$t('函数')}</th>
          <th>{$t('下次执行')}</th>
          <th>{$t('优先级')}</th>
          <th>{$t('间隔（秒）')}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {#each $eventStore ?? [] as it (it.func_name)}
          {@const draft = drafts[it.func_name]}
          {@const isOpen = expanded === it.func_name}
          {@const toggleId = scheduleId + '-toggle-' + it.func_name}
          {@const editorId = scheduleId + '-editor-' + it.func_name}
          <tr>
            <td>
              <Switch
                checked={it.enabled}
                onchange={(v) => setEventEnabled(dir, it.func_name, v)}
              />
            </td>
            <td>{$t(it.event_name || it.func_name)}</td>
            <td class="mono fn">{it.func_name}</td>
            <td>
              <input
                class="input dt"
                type="datetime-local"
                value={toLocalInput(it.next_tick)}
                onchange={(e) => saveNextTick(it, e.currentTarget.value)}
              />
            </td>
            <td>{it.priority}</td>
            <td>{it.interval}</td>
            <td>
              <button
                id={toggleId}
                class="mini editor-toggle"
                type="button"
                aria-expanded={isOpen}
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
              <td colspan="7" class="editor-cell">
                <div id={editorId} class="editor-motion" transition:collapse>
                  <div class="editor">
                    <div>
                      <div class="sec-title">{$t('每日重置 daily_reset（时 / 分 / 秒）')}</div>
                      {#each draft.daily_reset as tm, i (i)}
                        <div class="hms-row">
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="23"
                            value={tm[0]}
                            oninput={(e) => (tm[0] = toInt(e.currentTarget.value))}
                          />
                          {$t('时')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={tm[1]}
                            oninput={(e) => (tm[1] = toInt(e.currentTarget.value))}
                          />
                          {$t('分')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={tm[2]}
                            oninput={(e) => (tm[2] = toInt(e.currentTarget.value))}
                          />
                          {$t('秒')}
                          <button
                            class="mini"
                            type="button"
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
                        <div class="range-row">
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="23"
                            value={rg[0][0]}
                            oninput={(e) => (rg[0][0] = toInt(e.currentTarget.value))}
                          />
                          {$t('时')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={rg[0][1]}
                            oninput={(e) => (rg[0][1] = toInt(e.currentTarget.value))}
                          />
                          {$t('分')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={rg[0][2]}
                            oninput={(e) => (rg[0][2] = toInt(e.currentTarget.value))}
                          />
                          {$t('秒')}
                          <span class="dim">—</span>
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="23"
                            value={rg[1][0]}
                            oninput={(e) => (rg[1][0] = toInt(e.currentTarget.value))}
                          />
                          {$t('时')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={rg[1][1]}
                            oninput={(e) => (rg[1][1] = toInt(e.currentTarget.value))}
                          />
                          {$t('分')}
                          <input
                            class="input"
                            type="number"
                            min="0"
                            max="59"
                            value={rg[1][2]}
                            oninput={(e) => (rg[1][2] = toInt(e.currentTarget.value))}
                          />
                          {$t('秒')}
                          <button
                            class="mini"
                            type="button"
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
                      <div class="task-col">
                        <div class="sec-title">{$t('前置任务 pre_task')}</div>
                        {#each Object.entries(eventNames) as [fn, name] (fn)}
                          <label class="check">
                            <input
                              type="checkbox"
                              checked={draft.pre_task.includes(fn)}
                              onchange={(e) =>
                                toggleIn(draft.pre_task, fn, e.currentTarget.checked)}
                            />
                            {$t(name || fn)} <span class="mono fnname">{fn}</span>
                          </label>
                        {/each}
                      </div>
                      <div class="task-col">
                        <div class="sec-title">{$t('后续任务 post_task')}</div>
                        {#each Object.entries(eventNames) as [fn, name] (fn)}
                          <label class="check">
                            <input
                              type="checkbox"
                              checked={draft.post_task.includes(fn)}
                              onchange={(e) =>
                                toggleIn(draft.post_task, fn, e.currentTarget.checked)}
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
                        onclick={() => saveDraft(it.func_name, draft)}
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
            <td colspan="7" class="dim empty">{$t('暂无事件数据')}</td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
</div>

<style>
  .page {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    overflow: auto;
  }
  .toolbar {
    display: flex;
    gap: 10px;
    align-items: center;
    flex-wrap: wrap;
  }
  .table-wrap {
    overflow: auto;
  }
  .fn {
    color: var(--muted);
    font-size: 12px;
  }
  .dt {
    width: 210px;
  }
  .editor-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .editor-cell {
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
  .hms-row .input,
  .range-row .input {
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
</style>
