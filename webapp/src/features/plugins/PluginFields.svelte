<script lang="ts">
  import { untrack } from 'svelte';
  import PluginValue from './PluginValue.svelte';
  import { isSensitive } from '../../shared/utils/privacy';
  import { locale } from '../../shared/i18n';
  import { initialValue, label, type Field, type Values } from './plugins';
  let {
    schema,
    values = {},
    onedit,
  }: {
    schema: Field;
    values?: Values;
    onedit?: (values: Values, typing?: boolean) => void;
  } = $props();
  // The surrounding form remounts when loading plugin settings or selecting an action.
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
    sensitive={isSensitive(key)}
    value={draft[key]}
    required={schema.required?.includes(key)}
    onchange={(v, typing) => {
      draft[key] = v;
      onedit?.($state.snapshot(draft), typing);
    }}
  />
{/each}
<input type="hidden" name="plugin-values" value={JSON.stringify(draft)} />
