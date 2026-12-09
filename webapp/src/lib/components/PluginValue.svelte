<script lang="ts">
  import PluginValue from './PluginValue.svelte';
  import { locale, t } from '../i18n';
  import { label, initialValue, type Field, type Values } from '../plugins';
  let {
    field,
    title,
    value,
    required = false,
    onchange,
  }: {
    field: Field;
    title: string;
    value: unknown;
    required?: boolean;
    onchange: (next: unknown) => void;
  } = $props();
  const rows = $derived(Array.isArray(value) ? value : []);
  const object = $derived((value && typeof value === 'object' ? value : {}) as Values);
  function move(index: number, step: number) {
    const next = [...rows];
    [next[index], next[index + step]] = [next[index + step], next[index]];
    onchange(next);
  }
</script>

{#if field.type === 'object' || field.type === 'array'}
  <fieldset>
    <legend>{title}</legend>
    {#if value === undefined}
      <button class="mini" type="button" onclick={() => onchange(initialValue(field))}>
        {$t('添加')}
      </button>
    {:else}
      {#if field.type === 'object'}
        {#each Object.entries(field.properties ?? {}) as [key, child] (key)}
          <PluginValue
            field={child}
            title={label(child.title, $locale) || key}
            value={object[key]}
            required={field.required?.includes(key)}
            onchange={(v) => onchange({ ...object, [key]: v })}
          />
        {/each}
      {:else if field.items}
        {#each rows as row, i (i)}
          <div class="item">
            <PluginValue
              field={field.items}
              title={label(field.items.title, $locale) || String(i + 1)}
              value={row}
              onchange={(v) => onchange(rows.map((r, j) => (i === j ? v : r)))}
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
        <button class="mini" type="button" onclick={() => onchange(undefined)}>{$t('清空')}</button>
      {/if}
    {/if}
    {#if field.description}<small>{label(field.description, $locale)}</small>{/if}
  </fieldset>
{:else}
  <label>
    <span>{title}</span>
    {#if field.type === 'null'}
      <input
        type="checkbox"
        checked={value === null}
        disabled={required}
        onchange={(e) => onchange(e.currentTarget.checked ? null : undefined)}
      />
    {:else if field.enum}
      <select
        class="input"
        {required}
        value={value === undefined ? '' : String(value)}
        onchange={(e) => onchange(field.enum!.find((v) => String(v) === e.currentTarget.value))}
      >
        {#if !required || value === undefined}<option value=""></option>{/if}
        {#each field.enum as option (option)}<option value={String(option)}>
            {String(option)}
          </option>{/each}
      </select>
    {:else if field.type === 'boolean'}
      <input
        type="checkbox"
        checked={value === true}
        onchange={(e) => onchange(e.currentTarget.checked)}
      />
    {:else if field.type === 'number' || field.type === 'integer'}
      <input
        type="number"
        class="input"
        {required}
        min={field.minimum}
        max={field.maximum}
        step={field.type === 'integer' ? 1 : 'any'}
        value={value === undefined ? '' : Number(value)}
        oninput={(e) =>
          onchange(e.currentTarget.value === '' ? undefined : e.currentTarget.valueAsNumber)}
      />
    {:else}
      <input
        class="input"
        {required}
        minlength={field.minLength}
        maxlength={field.maxLength}
        value={String(value ?? '')}
        oninput={(e) =>
          onchange(
            e.currentTarget.value || (!required && field.default === undefined ? undefined : ''),
          )}
      />
    {/if}
    {#if field.description}<small>{label(field.description, $locale)}</small>{/if}
  </label>
{/if}

<style>
  label,
  fieldset {
    display: grid;
    min-width: 0;
    gap: 0.45rem;
    margin: 0.75rem 0;
  }
  fieldset {
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.7rem;
  }
  small {
    opacity: 0.75;
  }
  input[type='checkbox'],
  button {
    justify-self: start;
  }
  .buttons {
    display: flex;
    gap: 0.4rem;
  }
  .item {
    padding-left: 0.6rem;
    border-left: 2px solid var(--border);
  }
</style>
