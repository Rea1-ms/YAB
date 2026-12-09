<script lang="ts">
  import { untrack } from 'svelte';
  import PluginValue from './PluginValue.svelte';
  import { locale } from '../i18n';
  import { initialValue, label, type Field, type Values } from '../plugins';
  let { schema, values = {} }: { schema: Field; values?: Values } = $props();
  // The surrounding form remounts for each settings revision and action.
  let draft = $state<Values>(
    untrack(() =>
      Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, f]) => [
          key,
          Object.hasOwn(values, key)
            ? values[key]
            : schema.required?.includes(key)
              ? initialValue(f)
              : f.default,
        ]),
      ),
    ),
  );
</script>

{#each Object.entries(schema.properties ?? {}) as [key, field] (key)}
  <PluginValue
    {field}
    title={label(field.title, $locale) || key}
    value={draft[key]}
    required={schema.required?.includes(key)}
    onchange={(v) => {
      draft[key] = v;
    }}
  />
{/each}
<input type="hidden" name="plugin-values" value={JSON.stringify(draft)} />
