<script lang="ts">
  import { useAutoSave } from '../../../shared/utils/auto-save';
  import SaveStatus from '../../../shared/ui/SaveStatus.svelte';
  import { toStringArray } from './shared';
  import { t } from '../../../shared/i18n';

  const listId = $props.id();
  let {
    id,
    descriptionId,
    options = [],
    value,
    onchange,
    onEdit,
    recovered,
  }: {
    id?: string;
    descriptionId?: string;
    options: string[];
    value: unknown;
    onEdit: (raw: string) => () => Promise<boolean>;
    recovered?: string;
    onchange: (v: string[]) => Promise<boolean>;
  } = $props();

  let draft = $state('');
  let addName = $state('');
  let focused = $state(false);
  let edited = $state(false);
  let revision = 0;
  const autoSave = useAutoSave();

  // 远端值用逗号连接显示（参考旧 GUI）
  const remote = $derived(toStringArray(value).join(','));
  // 兼容含重名学生的候选列表，避免重复键导致整个配置页渲染失败。
  const studentOptions = $derived([...new Set(options)]);

  $effect(() => {
    const r = remote;
    if (!focused && !edited) draft = recovered ?? r;
  });

  function parseDraft(s: string): string[] {
    return s
      .split(/[,，]/)
      .map((x) => x.trim())
      .filter((x) => x !== '');
  }

  function edit(raw: string): void {
    draft = raw;
    const unchanged = onEdit(raw);
    const current = ++revision;
    edited = true;
    autoSave.schedule(async () => {
      const saved = raw === remote ? await unchanged() : await onchange(parseDraft(raw));
      if (saved && current === revision) edited = false;
      return saved;
    });
  }

  function onBlur(): void {
    focused = false;
    void autoSave.flush();
  }

  async function addStudent(): Promise<void> {
    const name = addName.trim();
    if (!name) return;
    if (!(await autoSave.flush(true))) return;
    if (addName.trim() === name) addName = '';
    const cur = toStringArray(value);
    if (!cur.includes(name)) await autoSave.commit(() => onchange([...cur, name]));
  }
</script>

<div class="wrap">
  <input
    class="input"
    {id}
    aria-describedby={descriptionId}
    placeholder={$t('学生名，逗号分隔')}
    value={draft}
    oninput={(event) => edit(event.currentTarget.value)}
    onfocus={() => (focused = true)}
    onblur={onBlur}
  />
  <SaveStatus queue={autoSave} />
  <div class="add-row">
    <input
      class="input"
      placeholder={$t('从列表选择或输入学生名…')}
      aria-label={$t('从列表选择或输入学生名…')}
      list={listId}
      bind:value={addName}
      onkeydown={(e) => e.key === 'Enter' && !e.isComposing && void addStudent()}
    />
    <datalist id={listId}>
      {#each studentOptions as s (s)}
        <option value={s}></option>
      {/each}
    </datalist>
    <button class="btn" type="button" onclick={() => void addStudent()}>{$t('添加')}</button>
  </div>
</div>

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .wrap > .input {
    width: 100%;
  }
  .add-row {
    display: flex;
    gap: var(--space-8);
    align-items: center;
  }
  .add-row .input {
    width: 100%;
    min-width: 0;
  }
  .add-row .btn {
    flex: none;
  }
</style>
