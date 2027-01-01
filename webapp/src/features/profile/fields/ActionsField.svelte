<script lang="ts">
  import { get } from 'svelte/store';
  import { editor } from '../stores';
  import { api } from '../../../shared/api/api';
  import { useFlushAutoSaves } from '../../../shared/utils/auto-save';
  import { toast } from '../../../shared/utils/toast';
  import { t, tNow } from '../../../shared/i18n';
  import type { ActionItem } from '../../../shared/api/types';

  let {
    actions = [],
    dir,
  }: {
    actions: ActionItem[];
    dir: string;
  } = $props();
  const flushAutoSaves = useFlushAutoSaves();
  let submitting = $state(false);

  async function run(task: string): Promise<void> {
    if (submitting) return;
    submitting = true;
    try {
      if (!(await flushAutoSaves()) || get(editor(dir).conflict)) return;
      if ((await api.tasks.run(dir, task)) !== undefined) {
        toast(
          'success',
          tNow()('已提交任务：{0}').replace('{0}', () => tNow()(task)),
        );
      }
    } finally {
      submitting = false;
    }
  }
</script>

<div class="actions">
  {#each actions as a (a.task)}
    <button class="btn" type="button" disabled={submitting} onclick={() => void run(a.task)}>
      {$t(a.label)}
    </button>
  {/each}
  {#if actions.length === 0}
    <span class="dim">{$t('暂无动作')}</span>
  {/if}
</div>

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-8);
  }
</style>
