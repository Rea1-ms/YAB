<script lang="ts">
  import { getDirStores } from '../stores';
  import { t } from '../i18n';
  import type { Panel } from '../types';
  import SectionPage from '../components/SectionPage.svelte';
  import SectionPanel from '../components/SectionPanel.svelte';
  import PanelAccordion from '../components/fields/PanelAccordion.svelte';

  let { dir }: { dir: string } = $props();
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
      panelIds: ['arenaPriority', 'totalForceFightPriority', 'drillConfig'],
    },
  ];
  const categorizedIds = new Set(categories.flatMap((category) => category.panelIds));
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
    return groups.filter((group) => group.panels.length > 0);
  });

  let selection = $state('config-daily');
  const active = $derived(
    sections.some((section) => section.id === selection) ? selection : (sections[0]?.id ?? ''),
  );
</script>

<SectionPage
  title="配置"
  className="config-page"
  {sections}
  {active}
  label="配置分类"
  onselect={(id) => (selection = id)}
>
  {#if !$panels}
    <p class="dim">{$t('面板加载中…')}</p>
  {:else if sections.length === 0}
    <p class="dim">{$t('暂无配置面板')}</p>
  {:else}
    {#each sections as section (section.id)}
      <SectionPanel id={section.id} active={active === section.id}>
        {#each section.panels as panel, i (panel.id)}
          <PanelAccordion {dir} {panel} args={$args ?? {}} defaultOpen={i === 0} />
        {/each}
      </SectionPanel>
    {/each}
  {/if}
</SectionPage>
