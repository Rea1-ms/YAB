<script lang="ts">
  import { untrack } from 'svelte';
  import { useAutoSave } from '../../../shared/utils/auto-save';
  import SaveStatus from '../../../shared/ui/SaveStatus.svelte';

  let {
    value,
    onSave,
    onEdit,
    recovered,
    max,
    min,
    integer = false,
    id,
    descriptionId,
  }: {
    value: unknown;
    /** 保存回调：收到的是输入框原始字符串 */
    onEdit: (raw: string) => () => Promise<boolean>;
    recovered?: string;
    onSave: (raw: string) => Promise<boolean>;
    max?: number;
    min?: number;
    integer?: boolean;
    id?: string;
    descriptionId?: string;
  } = $props();

  let draft = $state('');
  let focused = $state(false);
  let edited = $state(false);
  const autoSave = useAutoSave();
  let restore: () => Promise<boolean>;

  const remote = $derived(value == null ? '' : String(value));
  const precision = $derived(remote.split('.')[1]?.length ?? 0);

  // 仅在远端值变化且未在编辑时同步草稿
  $effect(() => {
    const r = recovered ?? remote;
    untrack(() => {
      if (!focused && !edited) draft = r;
    });
  });

  // type=number 不用 bind:value（Svelte 会把值转成 number/null），手动取字符串
  function commit(): void {
    if (!edited) {
      draft = recovered ?? remote;
      return;
    }
    const raw = draft;
    const unchanged = restore;
    void autoSave.commit(async () => {
      const saved = raw === remote ? await unchanged() : await onSave(raw);
      if (saved && draft === raw) {
        edited = false;
        if (!focused) draft = remote;
      }
      return saved;
    });
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.isComposing) (e.currentTarget as HTMLInputElement).blur();
  }
</script>

<input
  class="input"
  {id}
  aria-describedby={descriptionId}
  type="number"
  {min}
  {max}
  step={integer ? 1 : precision ? `1e-${precision}` : 'any'}
  value={draft}
  oninput={(e) => {
    restore = onEdit(e.currentTarget.value);
    edited = true;
    draft = e.currentTarget.value;
  }}
  onfocus={() => (focused = true)}
  onblur={() => {
    focused = false;
    commit();
  }}
  onkeydown={onKeydown}
/>
<SaveStatus queue={autoSave} />
