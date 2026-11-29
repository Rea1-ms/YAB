<script lang="ts">
  import { api } from '../../api';
  import { toast } from '../../toast';
  import { t, tNow } from '../../i18n';
  import type { ActionItem } from '../../types';

  let {
    actions = [],
    dir,
    disabled = false,
  }: {
    actions: ActionItem[];
    dir: string;
    disabled?: boolean;
  } = $props();

  async function run(task: string): Promise<void> {
    const r = await api.tasks.run(dir, task);
    if (r !== undefined) {
      toast(
        'success',
        tNow()('已提交任务：{0}').replace('{0}', () => tNow()(task)),
      );
    }
  }
</script>

<div class="actions">
  {#each actions as a (a.task)}
    <button class="btn" type="button" {disabled} onclick={() => void run(a.task)}>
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
    gap: 8px;
  }
</style>
