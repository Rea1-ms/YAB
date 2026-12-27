<script lang="ts">
  import { untrack } from 'svelte';
  import { useAutoSave } from '../../auto-save';

  let {
    value,
    onSave,
    max,
    id,
    descriptionId,
  }: {
    value: unknown;
    /** 保存回调：收到的是输入框原始字符串 */
    onSave: (raw: string) => Promise<boolean>;
    max?: number;
    id?: string;
    descriptionId?: string;
  } = $props();

  let draft = $state('');
  let focused = $state(false);
  const autoSave = useAutoSave();

  const remote = $derived(value == null ? '' : String(value));

  // 仅在远端值变化且未在编辑时同步草稿
  $effect(() => {
    const r = remote;
    untrack(() => {
      if (!focused) draft = r;
    });
  });

  // type=number 不用 bind:value（Svelte 会把值转成 number/null），手动取字符串
  function commit(): void {
    const raw = draft;
    void autoSave.commit(async () => raw === remote || (await onSave(raw)));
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
  {max}
  step="any"
  value={draft}
  oninput={(e) => (draft = (e.currentTarget as HTMLInputElement).value)}
  onfocus={() => (focused = true)}
  onblur={() => {
    focused = false;
    commit();
  }}
  onkeydown={onKeydown}
/>
