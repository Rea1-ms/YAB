<script lang="ts">
  import { pageWidths } from '../shared/ui/layout';
  import DailySchedule from '../features/scheduler/DailySchedule.svelte';
  import SectionPage from '../shared/ui/SectionPage.svelte';
  import PanelList, { panelDirectory } from '../features/profile/fields/PanelList.svelte';
  import { t } from '../shared/i18n';
  import { connected } from '../shared/api/connection';
  import { getDirStores } from '../features/profile/stores';

  import type { ItemNotice, PanelNotices } from '../features/profile/notices.svelte';
  let {
    dir,
    tasks,
    notices,
  }: { dir: string; tasks: ReadonlyMap<string, ItemNotice>; notices: PanelNotices } = $props();
  // 外层按配置目录重新挂载。
  // svelte-ignore state_referenced_locally
  const { args: argsStore, panels } = getDirStores(dir);

  const anchorPrefix = 'schedule-panel-';
  const storyPanels = $derived(
    ($panels?.panels ?? []).filter((panel) => panel.page === 'schedule'),
  );
  const sections = $derived([
    {
      id: 'schedule-daily',
      label: '每日任务',
      maxWidth: pageWidths.default,
      unread: tasks.size > 0,
    },
    {
      id: 'schedule-story',
      label: '主线和活动',
      unread: storyPanels.some((p) => notices.get(p.id)?.unread),
      directory: panelDirectory(storyPanels, anchorPrefix, notices),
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
      <DailySchedule {dir} {tasks} />
    {:else if !$panels}
      <p class="dim">{$t('面板加载中…')}</p>
    {:else if storyPanels.length === 0}
      <p class="dim">{$t('暂无配置面板')}</p>
    {:else}
      <fieldset class="section-cards" disabled={!$connected || !$argsStore}>
        <PanelList
          {dir}
          panels={storyPanels}
          args={$argsStore ?? {}}
          {expanded}
          {anchorPrefix}
          {notices}
        />
      </fieldset>
    {/if}
  {/snippet}
</SectionPage>
