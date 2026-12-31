<script lang="ts">
  import type { createAutoSave } from '../utils/auto-save';
  import { t } from '../i18n';

  let { queue }: { queue: ReturnType<typeof createAutoSave> } = $props();
  const status = $derived(queue.status);
</script>

<span class="feedback" class:idle={$status === 'idle'} class:failed={$status === 'failed'}>
  <span role="status" aria-atomic="true">
    {#if $status === 'saving'}{$t('保存中…')}{:else if $status === 'failed'}{$t('保存失败')}{/if}
  </span>
  {#if $status === 'failed'}
    <button type="button" onclick={() => void queue.flush(true)}>{$t('重试')}</button>
  {/if}
</span>

<style>
  .feedback {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-4);
    font-size: var(--font-size-caption);
    color: var(--muted);
  }
  .idle {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .failed {
    color: var(--danger);
  }
  button {
    background: transparent;
    border: none;
    padding: var(--space-4);
    font: inherit;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
  }
</style>
