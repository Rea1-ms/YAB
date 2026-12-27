<script lang="ts">
  import { untrack } from 'svelte';
  import { useAutoSave } from '../../auto-save';
  import { toStringArray } from './shared';
  import { t } from '../../i18n';

  const listId = $props.id();
  let {
    id,
    descriptionId,
    options = [],
    value,
    onchange,
  }: {
    id?: string;
    descriptionId?: string;
    options: string[];
    value: unknown;
    onchange: (v: string[]) => Promise<boolean>;
  } = $props();

  let draft = $state('');
  let addName = $state('');
  let focused = $state(false);
  const autoSave = useAutoSave();

  // 远端值用逗号连接显示（参考旧 GUI）
  const remote = $derived(toStringArray(value).join(','));
  // 兼容含重名学生的候选列表，避免重复键导致整个配置页渲染失败。
  const studentOptions = $derived([...new Set(options)]);

  // 仅在远端值变化且未在编辑时同步草稿
  $effect(() => {
    const r = remote;
    untrack(() => {
      if (!focused) draft = r;
    });
  });

  function parseDraft(s: string): string[] {
    return s
      .split(/[,，]/)
      .map((x) => x.trim())
      .filter((x) => x !== '');
  }

  function edit(raw: string): void {
    draft = raw;
    autoSave.schedule(async () => raw === remote || (await onchange(parseDraft(raw))));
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
    if (!cur.includes(name)) await onchange([...cur, name]);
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
    gap: 6px;
  }
  .wrap > .input {
    width: 100%;
  }
  .add-row {
    display: flex;
    gap: 8px;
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
