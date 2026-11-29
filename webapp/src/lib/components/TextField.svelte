<script lang="ts">
  import { onDestroy, untrack } from 'svelte';

  let {
    value,
    onSave,
    placeholder = '',
    type = 'text',
    id,
    descriptionId,
    immediate = false,
  }: {
    value: unknown;
    /** 保存回调：收到的是未经转换的原始字符串 */
    onSave: (raw: string) => void;
    placeholder?: string;
    type?: string;
    id?: string;
    descriptionId?: string;
    immediate?: boolean;
  } = $props();

  let draft = $state('');
  let focused = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const remote = $derived(value == null ? '' : String(value));

  // 仅在远端值变化且未在编辑时同步草稿，避免打断输入
  $effect(() => {
    const r = remote;
    untrack(() => {
      if (!focused) draft = r;
    });
  });

  function schedule(): void {
    if (immediate) {
      onSave(draft);
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }

  function flush(): void {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    if (draft !== remote) onSave(draft);
  }

  onDestroy(flush);
</script>

<input
  class="input"
  {type}
  {id}
  aria-describedby={descriptionId}
  {placeholder}
  bind:value={draft}
  oninput={(event) => {
    draft = event.currentTarget.value;
    schedule();
  }}
  onfocus={() => (focused = true)}
  onblur={() => {
    focused = false;
    flush();
  }}
/>
