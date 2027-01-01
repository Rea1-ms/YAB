<script lang="ts">
  import { advancedDrafts } from './drafts';
  import { isSensitive, redact } from '../../shared/utils/privacy';
  import { SvelteSet } from 'svelte/reactivity';
  import { editor, getDirStores, setConfigValue } from './stores';
  import { toast } from '../../shared/utils/toast';
  import { t, tNow } from '../../shared/i18n';
  import Switch from '../../shared/ui/Switch.svelte';
  import TextField from '../../shared/ui/TextField.svelte';
  import NumberField from './fields/NumberField.svelte';

  let { dir }: { dir: string } = $props();
  // dir 由外层 {#key dir} 保证变化时重挂载，初始化读取即最终值
  // svelte-ignore state_referenced_locally
  const { args: argsStore } = getDirStores(dir);

  const prefix = $props.id();
  let filter = $state('');
  let searchInput: HTMLInputElement;
  const saving = new SvelteSet<string>();
  // svelte-ignore state_referenced_locally
  const jsonDrafts = advancedDrafts(dir);
  let editing = $state<string>();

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
    return jsonDrafts.get(k)?.raw ?? JSON.stringify(v ?? null, null, 2);
  }

  function cancelJson(k: string): void {
    const draft = jsonDrafts.get(k);
    jsonDrafts.delete(k);
    void draft?.cancel();
  }

  async function applyJson(k: string): Promise<void> {
    const draft = jsonDrafts.get(k);
    if (!draft || saving.has(k)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft.raw);
    } catch {
      toast(
        'error',
        tNow()('{0}：JSON 解析失败').replace('{0}', () => k),
      );
      return;
    }
    if ((await applyValue(k, parsed)) && jsonDrafts.get(k) === draft) jsonDrafts.delete(k);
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

  <div class="card adv-list">
    {#each entries as [k, v] (k)}
      {const id = $derived(prefix + '-' + k)}
      <div
        class={['adv-row', { toggle: kindOf(v) === 'bool' }]}
        data-config-key={kindOf(v) === 'json' ? k : undefined}
      >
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
            <NumberField
              {id}
              value={v}
              recovered={editor(dir).getDraftText(k)}
              onEdit={(raw) => editor(dir).trackDraft(k, v, raw)}
              onSave={(raw) => saveNum(k, raw)}
            />
          {:else if kindOf(v) === 'str'}
            <TextField
              type={isSensitive(k) ? 'password' : 'text'}
              {id}
              value={v}
              recovered={editor(dir).getDraftText(k)}
              onEdit={(raw) => editor(dir).trackDraft(k, raw, raw)}
              onSave={(raw) => setConfigValue(dir, k, raw)}
            />
          {:else}
            {const raw = $derived(jsonDraft(k, v))}
            {const masked = $derived(editing !== k && (isSensitive(k) || redact(raw) !== raw))}
            <div class="v-with-btn">
              <textarea
                {id}
                class="input"
                rows="3"
                spellcheck="false"
                autocomplete="off"
                value={masked ? '••••••' : raw}
                onfocus={(event) => {
                  editing = k;
                  if (masked) event.currentTarget.value = raw;
                }}
                onblur={() => (editing = undefined)}
                oninput={(event) =>
                  jsonDrafts.set(k, {
                    raw: event.currentTarget.value,
                    cancel: editor(dir).trackDraft(k, v),
                  })
                }
              ></textarea>
              <button
                class="btn"
                type="button"
                aria-label={`${$t('应用')} ${k}`}
                disabled={saving.has(k) || !jsonDrafts.has(k)}
                aria-busy={saving.has(k)}
                onclick={() => applyJson(k)}
              >
                {$t('应用')}
              </button>
              {#if jsonDrafts.has(k)}
                <button
                  class="btn"
                  type="button"
                  disabled={saving.has(k)}
                  onclick={() => cancelJson(k)}
                >
                  {$t('取消')}
                </button>
              {/if}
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

<style>
  .advanced-content {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: var(--page-card-gap);
  }
  .adv-hint {
    color: var(--l2);
    font-size: var(--font-size-control);
    background: var(--warning-soft);
    border: 1px solid var(--warning-border);
    border-radius: var(--radius-panel);
    padding: var(--space-8) var(--space-14);
    flex: none;
  }
  .adv-tools {
    display: flex;
    gap: var(--space-12);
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
    gap: var(--space-16);
    padding: var(--space-10) var(--space-16);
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
    font-size: var(--font-size-detail);
    padding-top: var(--space-6);
    word-break: break-all;
  }
  .type {
    margin-left: var(--space-8);
    display: inline-block;
    flex: none;
    white-space: nowrap;
    color: var(--faint);
    font-size: var(--font-size-micro);
    border: var(--control-border);
    padding: 1px var(--space-6);
    border-radius: var(--radius-xs);
    font-family: var(--mono);
  }
  .adv-row .v {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .adv-row .v :global(.input) {
    width: 100%;
    max-width: none;
  }
  .v-with-btn {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-8);
    align-items: flex-start;
    max-width: none;
  }
  .v-with-btn textarea {
    flex: 1 1 120px;
    min-width: 0;
  }
  .empty {
    text-align: center;
    padding: var(--space-24);
  }
  @container (max-width: 440px) {
    .adv-row:not(.toggle) {
      flex-direction: column;
      gap: var(--space-8);
    }
    .adv-row .k,
    .adv-row .v {
      width: 100%;
    }
  }
</style>
