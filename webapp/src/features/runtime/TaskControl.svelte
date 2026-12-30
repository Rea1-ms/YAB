<script lang="ts">
  import { fullText } from '../../shared/utils/full-text';
  import { api } from '../../shared/api/api';
  import { desktopBackend } from '../../shared/api/backend';
  import Icon from '../../shared/ui/Icon.svelte';
  import { t, tNow } from '../../shared/i18n';
  import { collapse } from '../../shared/utils/motion';
  import { connected, meta } from '../../shared/api/connection';
  import { getDirStores } from '../profile/stores';
  import { toast } from '../../shared/utils/toast';

  let {
    dir,
    assetsId,
    assetsHidden,
    toggleAssets,
  }: { dir: string; assetsId: string; assetsHidden: boolean; toggleAssets: () => void } = $props();
  // svelte-ignore state_referenced_locally
  const { state: stateStore } = getDirStores(dir);
  const queuePreviewSize = 4;
  const queueId = $props.id();
  let taskInput = $state('');
  let toggling = $state(false);
  let submittingTask = $state(false);
  let queueExpanded = $state(false);

  const running = $derived($stateStore?.running ?? false);
  const unavailable = $derived(!$connected || !$meta?.ocr_ready || $desktopBackend.recovering);
  const buttonLabel = $derived($t($stateStore?.button || (running ? '停止' : '启动')));
  const currentTask = $derived($stateStore?.current || '暂无任务');
  const waiting = $derived($stateStore?.waiting ?? []);
  const preview = $derived(waiting.slice(0, queuePreviewSize));
  const remaining = $derived(waiting.slice(queuePreviewSize));
  async function toggleRun(): Promise<void> {
    if (unavailable || toggling) return;
    toggling = true;
    try {
      if (running) await api.tasks.stop(dir);
      else await api.tasks.start(dir);
    } finally {
      toggling = false;
    }
  }

  async function runTask(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (unavailable || submittingTask) return;
    const task = taskInput.trim();
    if (!task) {
      toast('info', tNow()('请输入任务名'));
      return;
    }
    submittingTask = true;
    try {
      if ((await api.tasks.run(dir, task)) !== undefined) {
        const translate = tNow();
        toast(
          'success',
          translate('已提交任务：{0}').replace('{0}', () => translate(task)),
        );
      }
    } finally {
      submittingTask = false;
    }
  }
</script>

{#snippet queueItems(tasks: string[])}
  <ul class="queue-items">
    {#each tasks as task, i (i)}
      <li>
        <button
          class="mini queue-item"
          type="button"
          aria-label={$t(task) + ' · ' + $t('点击填入运行任务')}
          {@attach fullText($t(task) + ' · ' + $t('点击填入运行任务'))}
          onclick={() => (taskInput = task)}
        >
          {$t(task)}
        </button>
      </li>
    {/each}
  </ul>
{/snippet}

<section class="card run-card" aria-label={$t('任务控制')}>
  <div class="run-head">
    <div class="run-status" role="status">
      <span class="run-indicator" class:running></span>
      <div>
        <h2>{running ? $t('运行中') : $t('未运行')}</h2>
        {#if running}
          <p>{$t(currentTask)}</p>
        {/if}
      </div>
    </div>
    <div class="run-actions">
      <button
        class="mini asset-toggle"
        type="button"
        aria-expanded={!assetsHidden}
        aria-controls={assetsHidden ? undefined : assetsId}
        onclick={toggleAssets}
      >
        <Icon name={assetsHidden ? 'eye' : 'eye-off'} size={15} />
        {$t(assetsHidden ? '显示资源' : '隐藏资源')}
      </button>
      <button
        class="btn run-toggle"
        class:primary={!running}
        class:danger={running}
        type="button"
        onclick={toggleRun}
        disabled={unavailable || toggling}
        aria-busy={toggling}
      >
        <Icon name={running ? 'stop' : 'play'} />
        {buttonLabel}
      </button>
    </div>
  </div>

  <div class="run-content">
    <div class="queue">
      <div class="queue-head">
        <h3>{$t('等待队列')} <span class="dim">({waiting.length})</span></h3>
        {#if remaining.length}
          <button
            class="mini queue-toggle"
            type="button"
            aria-expanded={queueExpanded}
            aria-controls={queueId}
            onclick={() => (queueExpanded = !queueExpanded)}
          >
            {queueExpanded ? $t('收起') : $t('展开队列')}
            <span class:expanded={queueExpanded}><Icon name="chevron" size={13} /></span>
          </button>
        {/if}
      </div>
      {#if preview.length}
        {@render queueItems(preview)}
      {:else}
        <p class="queue-empty dim">{$t('队列为空，可在下方输入任务名')}</p>
      {/if}
      <div id={queueId} inert={!queueExpanded}>
        {#if queueExpanded && remaining.length}
          <div transition:collapse>
            <div class="queue-overflow">
              {@render queueItems(remaining)}
            </div>
          </div>
        {/if}
      </div>
    </div>

    <form class="task-run" onsubmit={runTask}>
      <input
        class="input"
        aria-label={$t('输入任务名，单独运行一个任务')}
        placeholder={$t('输入任务名，单独运行一个任务')}
        bind:value={taskInput}
      />
      <button
        class="btn"
        type="submit"
        disabled={unavailable || submittingTask}
        aria-busy={submittingTask}
      >
        {$t('运行任务')}
      </button>
    </form>
  </div>
</section>

<style>
  .run-card {
    flex: none;
    min-width: 0;
    margin-block-end: var(--page-card-gap);
  }
  .run-head,
  .queue-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-12);
  }
  .run-head {
    padding: var(--space-12) var(--space-16);
    border-bottom: 1px solid var(--border);
  }
  .run-status {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: var(--space-12);
    overflow-wrap: anywhere;
  }
  .run-status h2 {
    margin: 0;
    font-size: var(--font-size-subtitle);
    font-weight: var(--weight-strong);
  }
  .run-status p {
    margin: var(--space-2) 0 0;
    color: var(--muted);
    font-size: var(--font-size-control);
  }
  .run-indicator {
    flex: none;
    width: 8px;
    height: 8px;
    margin-inline: var(--space-3);
    border-radius: var(--radius-circle);
    background: var(--faint);
  }
  .run-indicator.running {
    background: var(--ok);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 16%, transparent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .run-indicator.running {
      animation: run-pulse 2.4s ease-out infinite;
    }
    .queue-toggle span {
      transition: transform var(--duration-normal) ease;
    }
  }
  @keyframes run-pulse {
    50% {
      box-shadow: 0 0 0 6px color-mix(in srgb, var(--ok) 7%, transparent);
    }
  }
  .run-actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-6);
  }
  .asset-toggle,
  .run-toggle {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    gap: var(--space-6);
    min-block-size: 34px;
    white-space: nowrap;
  }
  .asset-toggle {
    padding-inline: var(--space-8);
    border-color: transparent;
    background: transparent;
  }
  .run-toggle {
    min-inline-size: 78px;
    padding-inline: var(--space-10);
  }
  .run-toggle.danger {
    color: var(--error-text);
    background: var(--error-bg);
    border-color: var(--error-border);
  }
  .run-content {
    display: grid;
    gap: var(--space-14);
    padding: var(--space-12) var(--space-16) var(--space-14);
  }
  .queue-head {
    margin-bottom: var(--space-6);
    min-block-size: 26px;
  }
  .queue-head h3 {
    margin: 0;
    font-size: var(--font-size-control);
    font-weight: var(--weight-semibold);
  }
  .queue-toggle {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    border-color: transparent;
    background: transparent;
  }
  .queue-toggle span {
    display: flex;
    transform: rotate(90deg);
  }
  .queue-toggle span.expanded {
    transform: rotate(-90deg);
  }
  .queue-items {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-6);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  @container (min-width: 620px) {
    .queue-items {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .queue-item {
    display: block;
    width: 100%;
    padding-block: var(--space-5);
    color: var(--l1);
    text-align: start;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .queue-overflow {
    max-block-size: 112px;
    overflow: auto;
    padding: var(--space-6) var(--space-3) var(--space-3);
    margin-inline: -3px;
  }
  .queue-empty {
    margin: 0;
  }
  .task-run {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-8);
  }
  .task-run .input {
    flex: 1 1 140px;
    min-width: 0;
  }
</style>
