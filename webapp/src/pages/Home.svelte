<script lang="ts">
  import { onMount } from 'svelte';
  import { navigate } from '../app/router';
  import { label, selectedTool } from '../features/plugins/plugins';
  import { locale } from '../shared/i18n';
  import { desktopBackend } from '../shared/api/backend';
  import AssetBar from '../features/runtime/AssetBar.svelte';
  import PageLayout from '../shared/ui/PageLayout.svelte';
  import RunLog from '../features/logs/RunLog.svelte';
  import { t } from '../shared/i18n';
  import { getDirStores } from '../features/profile/stores';
  import { toast } from '../shared/utils/toast';

  let { dir }: { dir: string } = $props();
  import TaskControl from '../features/runtime/TaskControl.svelte';
  import { defaultLayout, loadLayout } from '../features/plugins/home';
  import { combinedLogs } from '../features/logs/entries';
  // svelte-ignore state_referenced_locally
  const { log: logStore } = getDirStores(dir);
  const entries = $derived(combinedLogs($logStore, $desktopBackend.logs));
  const assetsId = $props.id();
  let layout = $state.raw(defaultLayout);
  const { sections, tools, showTasks, showAssets, showShortcuts, showEdit } = $derived(layout);
  const assetsStorageKey = 'baas.assetsHidden';
  let assetsHidden = $state(readAssetsHidden());
  function openTool(plugin: string, action?: string) {
    selectedTool.set({ dir, plugin, action });
    navigate(dir, 'plugins');
  }
  onMount(() => {
    const controller = new AbortController();
    void loadLayout(dir, controller.signal)
      .then((next) => {
        if (next && !controller.signal.aborted) layout = next;
      })
      .catch((error) => {
        if (!controller.signal.aborted) toast('error', String(error));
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
</script>

<PageLayout className="home-page" wide fill>
  {#if showEdit}<div>
      <button type="button" class="mini" onclick={() => openTool('baas.home-editor')}>
        {$t('编辑主页')}
      </button>
    </div>{/if}
  {#each sections as section (section)}
    {#if section === 'tasks' && showTasks}<TaskControl
        {dir}
        {assetsId}
        {assetsHidden}
        {toggleAssets}
      />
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
