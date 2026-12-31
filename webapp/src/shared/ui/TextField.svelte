<script lang="ts">
  import { useAutoSave } from '../utils/auto-save';
  import SaveStatus from './SaveStatus.svelte';

  let {
    value,
    onSave,
    onEdit,
    recovered,
    placeholder = '',
    type = 'text',
    id,
    name,
    descriptionId,
  }: {
    value: unknown;
    /** 保存回调：收到的是未经转换的原始字符串 */
    onSave: (raw: string) => Promise<boolean>;
    /** 记录本次输入，返回无需发写请求时的收尾回调。 */
    onEdit?: (raw: string) => () => Promise<boolean>;
    placeholder?: string;
    recovered?: string;
    type?: string;
    id?: string;
    name?: string;
    descriptionId?: string;
  } = $props();

  let draft = $state('');
  let focused = $state(false);
  let edited = $state(false);
  let revision = 0;
  const autoSave = useAutoSave();

  const remote = $derived(value == null ? '' : String(value));

  $effect(() => {
    const r = remote;
    if (!focused && !edited) draft = recovered ?? r;
  });

  function edit(raw: string): void {
    draft = raw;
    edited = true;
    const current = ++revision;
    const unchanged = onEdit?.(raw);
    // A pending value can disappear before the debounce expires (e.g. a rejected rename).
    const restored = unchanged && raw === remote;
    autoSave.schedule(async () => {
      const saved =
        restored || raw === remote
          ? current !== revision || !unchanged || (await unchanged())
          : await onSave(raw);
      if (saved && current === revision) edited = false;
      return saved;
    });
  }
</script>

<input
  class="input"
  {type}
  {id}
  {name}
  aria-describedby={descriptionId}
  {placeholder}
  value={draft}
  oninput={(event) => edit(event.currentTarget.value)}
  onfocus={() => (focused = true)}
  onblur={() => {
    focused = false;
    void autoSave.flush();
  }}
/>
<SaveStatus queue={autoSave} />
