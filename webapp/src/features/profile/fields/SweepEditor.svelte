<script lang="ts">
  import { useAutoSave } from '../../../shared/utils/auto-save';
  import SaveStatus from '../../../shared/ui/SaveStatus.svelte';
  import { editor } from '../stores';
  import { t } from '../../../shared/i18n';
  import type { StudentStages } from '../../../shared/api/types';

  let {
    id,
    descriptionId,
    dir,
    configKey,
    value,
    normal = true,
    studentStages = [],
    onSave,
  }: {
    id?: string;
    descriptionId?: string;
    dir: string;
    configKey: string;
    value: unknown; // 逗号分隔字符串 "1-1-1,1-2-3"
    normal: boolean; // 普通关（关卡 1..5、次数 1..3）或困难关（关卡 1..3、次数 1..3/max）
    studentStages: StudentStages[];
    /** 保存：走 set_sweep RPC，成功返回 true */
    onSave: (raw: string) => Promise<boolean>;
  } = $props();

  const remote = $derived(String(value ?? '').trim());
  const tokens = $derived(
    remote
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== ''),
  );

  let draft = $state('');
  let focused = $state(false);
  let edited = $state(false);
  let revision = 0;
  const autoSave = useAutoSave();

  // 自由文本草稿：未编辑时跟随远端
  $effect(() => {
    const r = remote;
    if (!focused && !edited) draft = editor(dir).getDraftText(configKey) ?? r;
  });

  // —— 添加行 ——
  const REGIONS = Array.from({ length: 30 }, (_, i) => String(i + 1));
  // normal 来自面板 schema，挂载后不变，仅取初始值
  // svelte-ignore state_referenced_locally
  const STAGES = Array.from({ length: normal ? 5 : 3 }, (_, i) => String(i + 1));
  // svelte-ignore state_referenced_locally
  const TIMES = normal ? ['1', '2', '3'] : ['1', '2', '3', 'max'];

  let addRegion = $state('1');
  let addStage = $state('1');
  let addTimes = $state('1');
  let addStudent = $state('');

  function saveTokens(list: string[]): Promise<boolean> {
    const raw = list.join(',');
    return autoSave.commit(() => onSave(raw));
  }

  async function addEntry(): Promise<void> {
    const token = `${addRegion}-${addStage}-${addTimes}`;
    if (!(await autoSave.flush(true)) || tokens.includes(token)) return;
    await saveTokens([...tokens, token]);
  }

  async function removeToken(i: number): Promise<void> {
    const token = tokens[i];
    if (!(await autoSave.flush(true)) || tokens[i] !== token) return;
    const next = tokens.filter((_, idx) => idx !== i);
    await saveTokens(next);
  }

  function editText(raw: string): void {
    draft = raw;
    const cleaned = raw
      .replace(/，/g, ',')
      .split(',')
      .map((x) => x.replace(/\s+/g, ''))
      .filter((x) => x !== '')
      .join(',');
    const unchanged = editor(dir).trackDraft(configKey, cleaned, raw);
    const current = ++revision;
    edited = true;
    autoSave.schedule(async () => {
      const saved = await (cleaned === remote ? unchanged() : onSave(cleaned));
      if (saved && current === revision) edited = false;
      return saved;
    });
  }

  async function addStudentStages(): Promise<void> {
    const entry = studentStages.find((s) => s.student === addStudent);
    addStudent = '';
    if (!entry || entry.stages.length === 0) return;
    if (!(await autoSave.flush(true))) return;
    const next = [...tokens];
    for (const stage of entry.stages) {
      if (!next.includes(stage)) next.push(stage);
    }
    await saveTokens(next);
  }

  function onBlurText(): void {
    focused = false;
    void autoSave.flush();
  }
</script>

<div class="wrap">
  <div class="chips">
    {#each tokens as token, i (token + i)}
      <span class="chip static">
        {token}
        <button
          class="op"
          type="button"
          title={$t('移除')}
          aria-label={`${$t('移除')} ${token}`}
          onclick={() => void removeToken(i)}
        >
          ×
        </button>
      </span>
    {/each}
    {#if tokens.length === 0}
      <span class="dim">{$t('暂无扫荡设置')}</span>
    {/if}
  </div>

  <div class="add-row">
    <select class="input" aria-label={$t('区域')} bind:value={addRegion}>
      {#each REGIONS as r (r)}<option value={r}>{r}</option>{/each}
    </select>
    <span class="dim">-</span>
    <select class="input" aria-label={$t('关卡')} bind:value={addStage}>
      {#each STAGES as s (s)}<option value={s}>{s}</option>{/each}
    </select>
    <span class="dim">-</span>
    <select class="input" aria-label={$t('次数')} bind:value={addTimes}>
      {#each TIMES as t (t)}<option value={t}>{t}</option>{/each}
    </select>
    <button class="btn" type="button" onclick={() => void addEntry()}>{$t('添加')}</button>
    {#if studentStages.length > 0}
      <select
        class="input student"
        aria-label={$t('按学生添加…')}
        bind:value={addStudent}
        onchange={() => void addStudentStages()}
      >
        <option value="" disabled>{$t('按学生添加…')}</option>
        {#each studentStages as s (s.student)}
          <option value={s.student}>{$t(s.student)}</option>
        {/each}
      </select>
    {/if}
  </div>

  <input
    class="input text"
    {id}
    aria-describedby={descriptionId}
    placeholder={$t('自由编辑，格式 关卡-次数，如 1-1-1,1-2-3')}
    value={draft}
    oninput={(event) => editText(event.currentTarget.value)}
    onfocus={() => (focused = true)}
    onblur={onBlurText}
  />
  <SaveStatus queue={autoSave} />
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6);
    align-items: center;
  }
  .chip.static {
    font-family: var(--mono);
  }
  .add-row {
    display: flex;
    gap: var(--space-6);
    align-items: center;
    flex-wrap: wrap;
  }
  .add-row .input {
    min-width: 48px;
    min-height: 30px;
    padding: var(--space-4) var(--space-8);
  }
  .add-row .student {
    min-width: 0;
  }
  .text {
    width: 100%;
  }
</style>
