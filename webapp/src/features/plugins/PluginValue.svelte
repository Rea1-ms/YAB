<script lang="ts">
  import Switch from '../../shared/ui/Switch.svelte';
  import PluginValue from './PluginValue.svelte';
  import { isSensitive } from '../../shared/utils/privacy';
  import { locale, t } from '../../shared/i18n';
  import { label, initialValue, type Field, type Values } from './plugins';
  let {
    field,
    title,
    value,
    required = false,
    sensitive = false,
    onchange,
  }: {
    field: Field;
    title: string;
    value: unknown;
    required?: boolean;
    sensitive?: boolean;
    onchange: (next: unknown, typing?: boolean) => void;
  } = $props();
  const id = $props.id();
  const hint = $derived(field.description ? id + '-hint' : undefined);
  const toggle = $derived(field.type === 'null' || (field.type === 'boolean' && !field.enum));
  const rows = $derived(Array.isArray(value) ? value : []);
  const object = $derived((value && typeof value === 'object' ? value : {}) as Values);
  function move(index: number, step: number) {
    const next = [...rows];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    onchange(next);
  }
</script>

{#if field.type === 'object' || field.type === 'array'}
  <div class="group" role="group" aria-labelledby={id} aria-describedby={hint}>
    <div class="group-header">
      <strong {id}>{title}</strong>
      <div class="buttons">
        {#if value === undefined}
          <button class="mini" type="button" onclick={() => onchange(initialValue(field))}>
            {$t('添加')}
          </button>
        {:else}
          {#if field.type === 'array' && field.items}
            <button
              class="mini"
              type="button"
              disabled={rows.length >= (field.maxItems ?? 256)}
              onclick={() => onchange([...rows, initialValue(field.items!)])}
            >
              {$t('添加')}
            </button>
          {/if}
          {#if !required && field.default === undefined}
            <button class="mini" type="button" onclick={() => onchange(undefined)}>
              {$t('清空')}
            </button>
          {/if}
        {/if}
      </div>
    </div>
    {#if field.description}<p class="hint" id={hint}>{label(field.description, $locale)}</p>{/if}
    {#if value !== undefined}
      {#if field.type === 'object'}
        {#each Object.entries(field.properties ?? {}) as [key, child] (key)}
          <PluginValue
            field={child}
            title={label(child.title, $locale) || key}
            sensitive={sensitive || isSensitive(key)}
            value={object[key]}
            required={field.required?.includes(key)}
            onchange={(v, typing) => onchange({ ...object, [key]: v }, typing)}
          />
        {/each}
      {:else if field.items}
        {#each rows as row, i (i)}
          <div class="item">
            <PluginValue
              field={field.items}
              {sensitive}
              title={label(field.items.title, $locale) || String(i + 1)}
              required
              value={row}
              onchange={(v, typing) =>
                onchange(
                  rows.map((r, j) => (i === j ? v : r)),
                  typing,
                )
              }
            />
            <div class="buttons">
              <button
                class="mini"
                type="button"
                aria-label={$t('上移')}
                disabled={i === 0}
                onclick={() => move(i, -1)}
              >
                ↑
              </button>
              <button
                class="mini"
                type="button"
                aria-label={$t('下移')}
                disabled={i + 1 === rows.length}
                onclick={() => move(i, 1)}
              >
                ↓
              </button>
              <button
                class="mini"
                type="button"
                disabled={rows.length <= (field.minItems ?? 0)}
                onclick={() => onchange(rows.filter((_, j) => i !== j))}
              >
                {$t('移除')}
              </button>
            </div>
          </div>
        {/each}
      {/if}
    {/if}
  </div>
{:else}
  <div
    class={[
      'form-field',
      {
        'switch-field': toggle,
        'short-number-field': field.type === 'number' || field.type === 'integer',
      },
    ]}
  >
    <div>
      <label class="form-field-label" for={id}>{title}</label>
      {#if field.description}<p class="hint" id={hint}>{label(field.description, $locale)}</p>{/if}
    </div>
    <div class="form-field-control">
      {#if toggle}
        <Switch
          {id}
          label={title}
          descriptionId={hint}
          checked={field.type === 'null' ? value === null : value === true}
          disabled={field.type === 'null' && required}
          onchange={(checked) =>
            onchange(field.type === 'null' ? (checked ? null : undefined) : checked)
          }
        />
      {:else if field.enum}
        <select
          {id}
          aria-describedby={hint}
          class="input"
          {required}
          value={value === undefined ? '' : String(value)}
          onchange={(e) => onchange(field.enum!.find((v) => String(v) === e.currentTarget.value))}
        >
          {#if !required || value === undefined}<option value=""></option>{/if}
          {#each field.enum as option (option)}
            <option value={String(option)}>
              {String(option)}
            </option>
          {/each}
        </select>
      {:else if field.type === 'number' || field.type === 'integer'}
        <input
          type="number"
          {id}
          aria-describedby={hint}
          class="input"
          {required}
          min={field.minimum}
          max={field.maximum}
          step={field.type === 'integer' ? 1 : 'any'}
          value={value === undefined ? '' : Number(value)}
          oninput={(e) =>
            onchange(e.currentTarget.value === '' ? undefined : e.currentTarget.valueAsNumber, true)
          }
        />
      {:else}
        <input
          {id}
          aria-describedby={hint}
          class="input"
          {required}
          type={sensitive ? 'password' : 'text'}
          autocomplete={sensitive ? 'new-password' : undefined}
          minlength={field.minLength}
          maxlength={field.maxLength}
          value={String(value ?? '')}
          oninput={(e) =>
            onchange(
              e.currentTarget.value || (!required && field.default === undefined ? undefined : ''),
              true,
            )
          }
        />
      {/if}
    </div>
  </div>
{/if}

<style>
  .form-field,
  .group {
    border-top: 1px solid var(--border);
  }
  .group {
    padding-block: var(--space-10);
  }
  .group-header,
  .buttons,
  .item {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    flex-wrap: wrap;
  }
  .group-header {
    justify-content: space-between;
    font-size: var(--font-size-control);
  }
  .item {
    padding-block: var(--space-6);
    padding-inline-start: var(--space-12);
  }
  .item > :global(.form-field),
  .item > :global(.group) {
    flex: 1 1 11rem;
  }
  .item > :global(.form-field) {
    border: 0;
  }
</style>
