<script lang="ts">
  import { getDirStores } from '../features/profile/stores';
  import { t } from '../shared/i18n';
  import { groupPanels } from '../features/profile/categories';
  import SectionPage from '../shared/ui/SectionPage.svelte';
  import PanelList, { panelDirectory } from '../features/profile/fields/PanelList.svelte';

  import type { PanelNotices } from '../features/profile/notices.svelte';

  let { dir, notices }: { dir: string; notices: PanelNotices } = $props();
  // svelte-ignore state_referenced_locally
  const { args, panels } = getDirStores(dir);

  const anchorPrefix = 'config-panel-';
  const configPanels = $derived(($panels?.panels ?? []).filter((panel) => panel.page === 'config'));
  const sections = $derived.by(() => {
    return groupPanels(configPanels).map((group) => ({
      ...group,
      unread: group.panels.some((panel) => notices.get(panel.id)?.unread),
      attention: group.panels.some((panel) => notices.get(panel.id)?.attention),
      directory: panelDirectory(group.panels, anchorPrefix, notices),
    }));
  });
</script>

<SectionPage title="配置" className="config-page" {sections} label="配置分类" responsive>
  {#snippet empty()}
    <p class="dim">{$t($panels ? '暂无配置面板' : '面板加载中…')}</p>
  {/snippet}
  {#snippet children(section, expanded)}
    <PanelList
      {dir}
      panels={section.panels}
      args={$args ?? {}}
      {expanded}
      {anchorPrefix}
      {notices}
    />
  {/snippet}
</SectionPage>
