import type { Panel } from '../../shared/api/types';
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
export function groupPanels(configPanels: Panel[]) {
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
}
