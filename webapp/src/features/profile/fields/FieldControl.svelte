<script lang="ts">
  /** 面板字段渲染分发器：按 field.type 选择对应控件并处理保存 */
  import { editor, setConfigFields, setSweep } from '../stores';
  import { t } from '../../../shared/i18n';
  import type { ConfigArgs, OptionItem, PanelField, ShopRow } from '../../../shared/api/types';
  import Switch from '../../../shared/ui/Switch.svelte';
  import TextField from '../../../shared/ui/TextField.svelte';
  import Checklist from './Checklist.svelte';
  import ShopChecklist from './ShopChecklist.svelte';
  import OrderedChecklist from './OrderedChecklist.svelte';
  import StudentText from './StudentText.svelte';
  import SlotsSelect from './SlotsSelect.svelte';
  import TagList from './TagList.svelte';
  import LessonEditor from './LessonEditor.svelte';
  import SweepEditor from './SweepEditor.svelte';
  import ActionsField from './ActionsField.svelte';
  import NumberField from './NumberField.svelte';
  import {
    fieldKey,
    isShopRow,
    saveFieldValue,
    saveNumberValue,
    saveSelectValue,
    toOptionPairs,
    toPlainStrings,
  } from './shared';

  let {
    dir,
    field,
    args,
    id,
    descriptionId,
  }: {
    dir: string;
    field: PanelField;
    args: ConfigArgs;
    id?: string;
    descriptionId?: string;
  } = $props();

  // __ 开头的字段（actions）无配置键
  const value = $derived(field.key && !field.key.startsWith('__') ? args[field.key] : undefined);

  const shopRows = $derived<ShopRow[]>((field.options ?? []).filter(isShopRow));

  /** 区域名称、次数和等级必须在同一版本中保存。 */
  async function saveLesson(times: number[], priorities: string[][]): Promise<void> {
    if (!field.key) return;
    await setConfigFields(dir, {
      [field.key]: times,
      lesson_each_region_object_priority: priorities,
      lesson_region_catalog: toPlainStrings(field.options),
    });
  }

  /** sweep_editor：保存走 set_sweep RPC */
  function saveSweep(raw: string): Promise<boolean> {
    return setSweep(dir, field.sweep_key ?? field.key ?? '', raw);
  }
</script>

{#if field.type === 'switch'}
  <Switch
    {id}
    {descriptionId}
    label={field.label}
    checked={value === true}
    onchange={(v) => void saveFieldValue(dir, field, v)}
  />
{:else if field.type === 'text'}
  <TextField
    recovered={editor(dir).getDraftText(fieldKey(field))}
    onEdit={(raw) => editor(dir).trackDraft(fieldKey(field), raw, raw)}
    {id}
    {descriptionId}
    {value}
    onSave={(raw) => saveFieldValue(dir, field, raw)}
  />
{:else if field.type === 'number'}
  <NumberField
    recovered={editor(dir).getDraftText(fieldKey(field))}
    onEdit={(raw) => editor(dir).trackDraft(fieldKey(field), value, raw)}
    {id}
    {descriptionId}
    {value}
    min={field.min}
    max={field.max}
    integer={field.coerce === 'int'}
    onSave={(raw) => saveNumberValue(dir, field, raw, value)}
  />
{:else if field.type === 'select'}
  <select
    class="input"
    {id}
    aria-describedby={descriptionId}
    value={value == null ? '' : String(value)}
    onchange={(e) => void saveSelectValue(dir, field, e.currentTarget.value)}
  >
    <option value="" disabled>{$t('请选择')}</option>
    {#each toOptionPairs(field.options as OptionItem[] | undefined) as [v, label] (v)}
      <option value={v}>{$t(label)}</option>
    {/each}
  </select>
{:else if field.type === 'checklist'}
  <Checklist
    options={toPlainStrings(field.options)}
    {value}
    onchange={(v) => void saveFieldValue(dir, field, v)}
  />
{:else if field.type === 'shop_checklist'}
  {#if field.key && args[field.key + 'NeedsReview']}
    <p role="status">
      {$t('商品目录或勾选已变化，已暂停购买。旧勾选序号')}
      {Array.isArray(value)
        ? value.flatMap((v, i) => (v === 1 || v === true ? [i + 1] : [])).join(', ')
        : '—'}
    </p>
    <button
      class="btn"
      type="button"
      onclick={() =>
        void saveFieldValue(
          dir,
          field,
          shopRows.map(() => 0),
        )
      }
    >
      {$t('清空旧勾选，重新选择')}
    </button>
  {:else}
    <ShopChecklist rows={shopRows} {value} onchange={(v) => void saveFieldValue(dir, field, v)} />
  {/if}
{:else if field.type === 'ordered_checklist'}
  <OrderedChecklist
    options={toPlainStrings(field.options)}
    {value}
    onchange={(v) => void saveFieldValue(dir, field, v)}
  />
{:else if field.type === 'student_text'}
  <StudentText
    recovered={editor(dir).getDraftText(fieldKey(field))}
    onEdit={(raw) => editor(dir).trackDraft(fieldKey(field), value, raw)}
    {id}
    {descriptionId}
    options={toPlainStrings(field.options)}
    {value}
    onchange={(v) => saveFieldValue(dir, field, v)}
  />
{:else if field.type === 'slots_select'}
  <SlotsSelect
    options={toPlainStrings(field.options)}
    {value}
    coerce={field.coerce}
    onchange={(v) => void saveFieldValue(dir, field, v)}
  />
{:else if field.type === 'tag_list'}
  <TagList {id} {descriptionId} {value} onchange={(v) => void saveFieldValue(dir, field, v)} />
{:else if field.type === 'lesson_editor'}
  <LessonEditor
    regions={toPlainStrings(field.options)}
    levels={field.levels ?? []}
    levelLabels={field.level_labels ?? field.levels ?? []}
    times={field.key ? args[field.key] : undefined}
    priorities={args['lesson_each_region_object_priority']}
    catalog={args['lesson_region_catalog']}
    onChange={(t, p) => void saveLesson(t, p)}
  />
{:else if field.type === 'sweep_editor'}
  <SweepEditor
    {id}
    {descriptionId}
    {dir}
    configKey={field.sweep_key ?? field.key ?? ''}
    {value}
    normal={field.normal !== false}
    studentStages={field.student_stages ?? []}
    onSave={saveSweep}
  />
{:else if field.type === 'actions'}
  <ActionsField actions={field.actions ?? []} {dir} />
{:else}
  <span class="dim">{$t('未知字段类型：{0}').replace('{0}', () => field.type)}</span>
{/if}
