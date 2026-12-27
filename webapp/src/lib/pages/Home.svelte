<script lang="ts">
  import { onMount } from 'svelte';
  import { fullText } from '../full-text';
  import { navigate } from '../router';
  import {
    label,
    pluginRequest,
    selectedTool,
    type Catalog,
    type Plugin,
    type Settings,
  } from '../plugins';
  import { locale } from '../i18n';
  import { api } from '../api';
  import { desktopBackend } from '../backend';
  import AssetBar from '../components/AssetBar.svelte';
  import Icon from '../components/Icon.svelte';
  import PageLayout from '../components/PageLayout.svelte';
  import RunLog from '../components/RunLog.svelte';
  import { t, tNow } from '../i18n';
  import { collapse } from '../motion';
  import { connected, getDirStores, meta } from '../stores';
  import { toast } from '../toast';

  let { dir }: { dir: string } = $props();
  // 由外层按配置目录重新挂载。
  // svelte-ignore state_referenced_locally
  const { log: logStore, state: stateStore } = getDirStores(dir);

  const queuePreviewSize = 4;
  const queueId = $props.id();
  const assetsId = queueId + '-assets';
  const assetsStorageKey = 'baas.assetsHidden';
  let assetsHidden = $state(readAssetsHidden());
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
  // Keep append order within each source even when the system clock goes back.
  const entries = $derived.by(() => {
    const recovery = $desktopBackend.logs;
    const rows = [];
    let i = 0;
    for (const row of $logStore) {
      while (i < recovery.length && recovery[i].t < row.t) rows.push(recovery[i++]);
      rows.push(row);
    }
    return [...rows, ...recovery.slice(i)].slice(-500);
  });

  const defaultSections = ['tasks', 'assets', 'logs', 'shortcuts'];
  let sections = $state(defaultSections);
  let tools = $state<Plugin[]>([]);
  let showTasks = $state(true),
    showAssets = $state(true),
    showShortcuts = $state(true),
    showEdit = $state(false);
  function openTool(plugin: string, action?: string) {
    selectedTool.set({ dir, plugin, action });
    navigate(dir, 'plugins');
  }
  onMount(() => {
    const controller = new AbortController();
    async function loadLayout() {
      const catalog = await pluginRequest<Catalog>(
        'catalog',
        { config_id: dir },
        controller.signal,
      );
      tools = catalog.plugins.filter((p) => p.enabled);
      if (!tools.some((p) => p.id === 'baas.home-editor')) return;
      const { values } = await pluginRequest<Settings>(
        'settings',
        { config_id: dir, plugin_id: 'baas.home-editor' },
        controller.signal,
      );
      const order = Array.isArray(values.section_order)
        ? values.section_order.filter((item) => defaultSections.includes(item))
        : [];
      sections = [...new Set([...order, ...defaultSections])];
      showAssets = values.assets_visible !== false;
      showTasks = values.tasks_visible !== false;
      showShortcuts = values.shortcuts_visible !== false;
      showEdit = values.show_edit_entry !== false;
    }
    void loadLayout().catch((e) => {
      if (!controller.signal.aborted) toast('error', String(e));
    });
    return () => controller.abort();
  });

  function readAssetsHidden(): boolean {
    try {
      return localStorage.getItem(assetsStorageKey) === 'true';
    } catch {
      return false;
    }
  }

  function toggleAssets(): void {
    assetsHidden = !assetsHidden;
    try {
      localStorage.setItem(assetsStorageKey, String(assetsHidden));
    } catch {
      // 浏览器关闭本地存储时，当前页面仍可切换。
    }
  }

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

{#snippet taskCard()}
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
{/snippet}

<PageLayout className="home-page" wide fill>
  {#if showEdit}<div>
      <button type="button" class="mini" onclick={() => openTool('baas.home-editor')}>
        {$t('编辑主页')}
      </button>
    </div>{/if}
  {#each sections as section (section)}
    {#if section === 'tasks' && showTasks}{@render taskCard()}
    {:else if section === 'assets' && showAssets}<AssetBar
        {dir}
        id={assetsId}
        visible={!assetsHidden || !showTasks}
      />
    {:else if section === 'logs'}{#key dir}<RunLog {entries} />{/key}
    {:else if section === 'shortcuts' && showShortcuts}
      {#each tools as tool (tool.id)}
        {#each tool.contributions?.home ?? [] as card (card.id)}
          <div>
            <button type="button" class="btn" onclick={() => openTool(tool.id, card.action_id)}>
              {label(card.title, $locale)}
            </button>
          </div>
        {/each}
      {/each}
    {/if}
  {/each}
</PageLayout>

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
    gap: 12px;
  }
  .run-head {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }
  .run-status {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 12px;
    overflow-wrap: anywhere;
  }
  .run-status h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }
  .run-status p {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 13px;
  }
  .run-indicator {
    flex: none;
    width: 8px;
    height: 8px;
    margin-inline: 3px;
    border-radius: 50%;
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
      transition: transform 180ms ease;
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
    gap: 6px;
  }
  .asset-toggle,
  .run-toggle {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    min-block-size: 34px;
    white-space: nowrap;
  }
  .asset-toggle {
    padding-inline: 8px;
    border-color: transparent;
    background: transparent;
  }
  .run-toggle {
    min-inline-size: 78px;
    padding-inline: 10px;
  }
  .run-toggle.danger {
    color: #f2a3aa;
    background: #a8465020;
    border-color: #a8465080;
  }
  .run-content {
    display: grid;
    gap: 14px;
    padding: 12px 16px 14px;
  }
  .queue-head {
    margin-bottom: 6px;
    min-block-size: 26px;
  }
  .queue-head h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .queue-toggle {
    display: flex;
    align-items: center;
    gap: 4px;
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
    gap: 6px;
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
    padding-block: 5px;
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
    padding: 6px 3px 3px;
    margin-inline: -3px;
  }
  .queue-empty {
    margin: 0;
  }
  .task-run {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .task-run .input {
    flex: 1 1 140px;
    min-width: 0;
  }
</style>
