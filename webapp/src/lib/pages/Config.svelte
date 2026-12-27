<script lang="ts">
  import { getDirStores } from '../stores';
  import { t } from '../i18n';
  import type { Panel } from '../types';
  import SectionPage from '../components/SectionPage.svelte';
  import PanelList, { panelDirectory } from '../components/fields/PanelList.svelte';

  import type { Review } from '../notices.svelte';

  let { dir, reviews }: { dir: string; reviews: ReadonlyMap<string, Review> } = $props();
  // svelte-ignore state_referenced_locally
  const { args, panels } = getDirStores(dir);

  const categories = [
    {
      id: 'config-daily',
      label: '日常与养成',
      panelIds: ['cafeInvite', 'schedulePriority', 'createPriority', 'friendWhiteList'],
    },
    { id: 'config-shops', label: '商店购买', panelIds: ['shopPriority', 'arenaShopPriority'] },
    { id: 'config-sweep', label: '体力与扫荡', panelIds: ['mainlinePriority', 'sweepCountConfig'] },
    {
      id: 'config-battle',
      label: '竞技与挑战',
      panelIds: ['arenaPriority', 'totalForceFightPriority', 'finalRestriction', 'drillConfig'],
    },
  ];
  const categorizedIds = new Set(categories.flatMap((category) => category.panelIds));
  const anchorPrefix = 'config-panel-';
  const configPanels = $derived(($panels?.panels ?? []).filter((panel) => panel.page === 'config'));
  const sections = $derived.by(() => {
    const groups: { id: string; label: string; panels: Panel[] }[] = categories.map(
      ({ id, label, panelIds }) => ({
        id,
        label,
        panels: configPanels.filter((panel) => panelIds.includes(panel.id)),
      }),
    );
    groups.push({
      id: 'config-other',
      label: '其他',
      panels: configPanels.filter((panel) => !categorizedIds.has(panel.id)),
    });
    return groups
      .filter((group) => group.panels.length > 0)
      .map((group) => ({
        ...group,
        unread: group.panels.some((panel) => reviews.has(panel.id)),
        directory: panelDirectory(group.panels, anchorPrefix).map((entry, i) => ({
          ...entry,
          unread: reviews.has(group.panels[i].id),
        })),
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
      {reviews}
    />
  {/snippet}
</SectionPage>
