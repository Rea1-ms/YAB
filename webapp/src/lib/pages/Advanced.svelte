<script lang="ts">
  import { trackInput } from '../features/profile/input';
  import { SvelteSet } from 'svelte/reactivity';
  import { editor, getDirStores, setConfigValue } from '../stores';
  import { toast } from '../toast';
  import { t, tNow } from '../i18n';
  import PageLayout from '../components/PageLayout.svelte';
  import Switch from '../components/Switch.svelte';
  import TextField from '../components/TextField.svelte';
  import NumberField from '../components/fields/NumberField.svelte';

  let { dir }: { dir: string } = $props();
  // dir 由外层 {#key dir} 保证变化时重挂载，初始化读取即最终值
  // svelte-ignore state_referenced_locally
  const { args: argsStore } = getDirStores(dir);

  const prefix = $props.id();
  let filter = $state('');
  let searchInput: HTMLInputElement;
  const saving = new SvelteSet<string>();
  let jsonDrafts = $state<Record<string, string>>({});

  // 日程的三个字段只能在日程面板一起确认和保存。
  const excluded = new Set([
    'bannerVisibility',
    'lesson_region_catalog',
    'lesson_times',
    'lesson_each_region_object_priority',
  ]);
  const configurableEntries = $derived(
    Object.entries($argsStore ?? {}).filter(([key]) => !excluded.has(key)),
  );
  const entries = $derived(
    configurableEntries.filter(([k]) => k.toLowerCase().includes(filter.trim().toLowerCase())),
  );

  function kindOf(v: unknown): string {
    if (typeof v === 'boolean') return 'bool';
    if (typeof v === 'number') return 'num';
    if (typeof v === 'string') return 'str';
    return 'json';
  }

  function jsonDraft(k: string, v: unknown): string {
    return jsonDrafts[k] ?? JSON.stringify(v ?? null, null, 2);
  }

  function onJsonInput(k: string, s: string): void {
    jsonDrafts = { ...jsonDrafts, [k]: s };
  }

  async function applyJson(k: string): Promise<void> {
    const raw = jsonDrafts[k];
    if (raw === undefined || saving.has(k)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      toast(
        'error',
        tNow()('{0}：JSON 解析失败').replace('{0}', () => k),
      );
      return;
    }
    if ((await applyValue(k, parsed)) && jsonDrafts[k] === raw) delete jsonDrafts[k];
  }

  async function saveNum(k: string, raw: string): Promise<boolean> {
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n)) {
      toast(
        'error',
        tNow()('{0}：不是有效数字').replace('{0}', () => k),
      );
      return false;
    }
    return setConfigValue(dir, k, n);
  }

  async function applyValue(k: string, v: unknown): Promise<boolean> {
    if (saving.has(k)) return false;
    saving.add(k);
    try {
      return await setConfigValue(dir, k, v);
    } finally {
      saving.delete(k);
    }
  }
</script>

<PageLayout title="高级" className="advanced-page">
  <div class="advanced-content">
    <div class="adv-hint">{$t('修改高级配置可能影响脚本运行')}</div>

    <div class="adv-tools">
      <input
        class="input"
        aria-label={$t('搜索键名')}
        placeholder={$t('搜索键名…')}
        bind:this={searchInput}
        bind:value={filter}
      />
      <span class="dim">{entries.length} / {configurableEntries.length} {$t('项')}</span>
    </div>

    <div class="card adv-list" oninputcapture={(event) => trackInput(dir, event)}>
      {#each entries as [k, v] (k)}
        {@const id = prefix + '-' + k}
        <div class="adv-row" class:toggle={kindOf(v) === 'bool'} data-config-key={k}>
          <div class="k mono">
            <label for={id}>{k}</label>
            <span class="type">{kindOf(v)}</span>
          </div>
          <div class="v">
            {#if kindOf(v) === 'bool'}
              <Switch
                {id}
                label={k}
                checked={v === true}
                disabled={saving.has(k)}
                onchange={(b) => applyValue(k, b)}
              />
            {:else if kindOf(v) === 'num'}
              <NumberField {id} value={v} onSave={(raw) => saveNum(k, raw)} />
            {:else if kindOf(v) === 'str'}
              <TextField
                {id}
                value={v}
                onEdit={(raw) => editor(dir).trackText(k, raw)}
                onSave={(raw) => setConfigValue(dir, k, raw)}
              />
            {:else}
              <div class="v-with-btn">
                <textarea
                  {id}
                  class="input"
                  rows="3"
                  value={jsonDraft(k, v)}
                  oninput={(e) => onJsonInput(k, e.currentTarget.value)}></textarea>
                <button
                  class="btn"
                  type="button"
                  aria-label={`${$t('应用')} ${k}`}
                  disabled={saving.has(k) || jsonDrafts[k] === undefined}
                  aria-busy={saving.has(k)}
                  onclick={() => applyJson(k)}
                >
                  {$t('应用')}
                </button>
              </div>
            {/if}
          </div>
        </div>
      {/each}
      {#if entries.length === 0}
        <div class="empty dim">
          {$t('无匹配配置项')}
          {#if filter.trim()}
            <button
              class="mini"
              type="button"
              onclick={() => {
                filter = '';
                searchInput.focus();
              }}
            >
              {$t('清空搜索')}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</PageLayout>

<style>
  .advanced-content {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--page-card-gap);
  }
  .adv-hint {
    color: var(--l2);
    font-size: 13px;
    background: rgba(224, 175, 104, 0.08);
    border: 1px solid rgba(224, 175, 104, 0.3);
    border-radius: 8px;
    padding: 8px 14px;
    flex: none;
  }
  .adv-tools {
    display: flex;
    gap: 12px;
    align-items: center;
    flex: none;
  }
  .adv-tools .input {
    width: min(280px, 70%);
    min-width: 0;
  }
  .adv-list {
    display: flex;
    flex-direction: column;
  }
  .adv-row {
    display: flex;
    gap: 16px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    align-items: flex-start;
  }
  .adv-row.toggle {
    align-items: center;
  }
  .adv-row.toggle .k {
    padding-top: 0;
    width: auto;
    flex: 1;
    min-width: 0;
  }
  .adv-row.toggle .v {
    flex: none;
    width: auto;
  }
  .adv-row:last-child {
    border-bottom: none;
  }
  .adv-row .k {
    width: 38%;
    max-width: none;
    flex: none;
    font-size: 12.5px;
    padding-top: 6px;
    word-break: break-all;
  }
  .type {
    margin-left: 8px;
    display: inline-block;
    flex: none;
    white-space: nowrap;
    color: var(--faint);
    font-size: 10px;
    border: 1px solid var(--border);
    padding: 1px 6px;
    border-radius: 4px;
    font-family: var(--mono);
  }
  .adv-row .v {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .adv-row .v :global(.input) {
    width: 100%;
    max-width: none;
  }
  .v-with-btn {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: flex-start;
    max-width: none;
  }
  .v-with-btn textarea {
    flex: 1 1 120px;
    min-width: 0;
  }
  .empty {
    text-align: center;
    padding: 24px;
  }
  @container (max-width: 440px) {
    .adv-row:not(.toggle) {
      flex-direction: column;
      gap: 8px;
    }
    .adv-row .k,
    .adv-row .v {
      width: 100%;
    }
  }
</style>
