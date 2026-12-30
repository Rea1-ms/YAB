import { pluginProfile } from './plugin-notices.svelte';
import { pluginRequest, type Settings, type Plugin } from './plugins';
export const defaultLayout = {
  sections: ['tasks', 'assets', 'logs', 'shortcuts'],
  tools: [] as Plugin[],
  showTasks: true,
  showAssets: true,
  showShortcuts: true,
  showEdit: false,
};
export async function loadLayout(dir: string, signal: AbortSignal) {
  const catalog = await pluginProfile(dir).loadCatalog();
  if (signal.aborted) return;
  const tools = catalog.plugins.filter((p) => p.enabled);
  if (!tools.some((p) => p.id === 'baas.home-editor')) return { ...defaultLayout, tools };
  const { values } = await pluginRequest<Settings>(
    'settings',
    { config_id: dir, plugin_id: 'baas.home-editor' },
    signal,
  );
  const order = Array.isArray(values.section_order)
    ? values.section_order.filter((item) => defaultLayout.sections.includes(item))
    : [];

  return {
    tools,
    sections: [...new Set([...order, ...defaultLayout.sections])],
    showAssets: values.assets_visible !== false,
    showTasks: values.tasks_visible !== false,
    showShortcuts: values.shortcuts_visible !== false,
    showEdit: values.show_edit_entry !== false,
  };
}
