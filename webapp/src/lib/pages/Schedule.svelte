<script lang="ts">
  import DailySchedule from '../components/DailySchedule.svelte';
  import SectionPage from '../components/SectionPage.svelte';
  import PanelList, { panelDirectory } from '../components/fields/PanelList.svelte';
  import { t } from '../i18n';
  import { connected, getDirStores } from '../stores';

  let { dir }: { dir: string } = $props();
  // 外层按配置目录重新挂载。
  // svelte-ignore state_referenced_locally
  const { args: argsStore, panels } = getDirStores(dir);

  const anchorPrefix = 'schedule-panel-';
  const storyPanels = $derived(
    ($panels?.panels ?? []).filter((panel) => panel.page === 'schedule'),
  );
  const sections = $derived([
    { id: 'schedule-daily', label: '每日任务', maxWidth: 1440 },
    {
      id: 'schedule-story',
      label: '主线和活动',
      directory: panelDirectory(storyPanels, anchorPrefix),
    },
  ] as const);
</script>

<SectionPage
  title="调度"
  className="schedule-page"
  {sections}
  label="调度分类"
  responsive
  openOnDirectorySelect
>
  {#snippet children(section, expanded)}
    {#if section.id === 'schedule-daily'}
      <DailySchedule {dir} />
    {:else if !$panels}
      <p class="dim">{$t('面板加载中…')}</p>
    {:else if storyPanels.length === 0}
      <p class="dim">{$t('暂无配置面板')}</p>
    {:else}
      <fieldset class="section-cards" disabled={!$connected || !$argsStore}>
        <PanelList {dir} panels={storyPanels} args={$argsStore ?? {}} {expanded} {anchorPrefix} />
      </fieldset>
    {/if}
  {/snippet}
</SectionPage>
