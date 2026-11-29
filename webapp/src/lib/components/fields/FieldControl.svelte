<script lang="ts">
  /** 面板字段渲染分发器：按 field.type 选择对应控件并处理保存 */
  import { setConfigValue, setSweep } from '../../stores';
  import { t } from '../../i18n';
  import type { ConfigArgs, OptionItem, PanelField, ShopRow } from '../../types';
  import Switch from '../Switch.svelte';
  import TextField from '../TextField.svelte';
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
    stage,
    blockActions = false,
    id,
    descriptionId,
  }: {
    dir: string;
    field: PanelField;
    args: ConfigArgs;
    stage?: (key: string, value: unknown) => void;
    blockActions?: boolean;
    id?: string;
    descriptionId?: string;
  } = $props();

  async function write(config: string, key: string, value: unknown): Promise<boolean> {
    if (!stage) return setConfigValue(config, key, value);
    stage(key, value);
    return true;
  }

  // __ 开头的字段（actions）无配置键
  const value = $derived(field.key && !field.key.startsWith('__') ? args[field.key] : undefined);

  const shopRows = $derived<ShopRow[]>((field.options ?? []).filter(isShopRow));

  /** lesson_editor：同时保存 lesson_times 与 lesson_each_region_object_priority */
  async function saveLesson(times: number[], priorities: string[][]): Promise<void> {
    if (!field.key) return;
    await write(dir, field.key, times);
    await write(dir, 'lesson_each_region_object_priority', priorities);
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
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'text'}
  <TextField
    {id}
    {descriptionId}
    {value}
    immediate={!!stage}
    onSave={(raw) => void saveFieldValue(dir, field, raw, write)}
  />
{:else if field.type === 'number'}
  <NumberField
    {id}
    {descriptionId}
    {value}
    max={field.max}
    onSave={(raw) => void saveNumberValue(dir, field, raw, value, write)}
  />
{:else if field.type === 'select'}
  <select
    class="input"
    {id}
    aria-describedby={descriptionId}
    value={value == null ? '' : String(value)}
    onchange={(e) => void saveSelectValue(dir, field, e.currentTarget.value, write)}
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
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'shop_checklist'}
  <ShopChecklist
    rows={shopRows}
    {value}
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'ordered_checklist'}
  <OrderedChecklist
    options={toPlainStrings(field.options)}
    {value}
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'student_text'}
  <StudentText
    options={toPlainStrings(field.options)}
    {value}
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'slots_select'}
  <SlotsSelect
    options={toPlainStrings(field.options)}
    {value}
    coerce={field.coerce}
    onchange={(v) => void saveFieldValue(dir, field, v, write)}
  />
{:else if field.type === 'tag_list'}
  <TagList {value} onchange={(v) => void saveFieldValue(dir, field, v, write)} />
{:else if field.type === 'lesson_editor'}
  <LessonEditor
    regions={toPlainStrings(field.options)}
    levels={field.levels ?? []}
    levelLabels={field.level_labels ?? field.levels ?? []}
    times={field.key ? args[field.key] : undefined}
    priorities={args['lesson_each_region_object_priority']}
    onChange={(t, p) => void saveLesson(t, p)}
  />
{:else if field.type === 'sweep_editor'}
  <SweepEditor
    {value}
    normal={field.normal !== false}
    studentStages={field.student_stages ?? []}
    onSave={saveSweep}
  />
{:else if field.type === 'actions'}
  <ActionsField actions={field.actions ?? []} {dir} disabled={blockActions} />
{:else}
  <span class="dim">{$t('未知字段类型：{0}').replace('{0}', () => field.type)}</span>
{/if}
