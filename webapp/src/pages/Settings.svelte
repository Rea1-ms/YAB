<script lang="ts">
  import { readable } from 'svelte/store';
  import { trackInput } from '../features/profile/input';
  import { connected } from '../shared/api/connection';
  import { getDirStores } from '../features/profile/stores';
  import { getProfileDraft } from '../features/settings/settings-drafts.svelte';
  import { shortcutSettings, webSettings } from '../features/settings/settings-notices.svelte';
  import SectionPage from '../shared/ui/SectionPage.svelte';
  import PanelList, { panelDirectory } from '../features/profile/fields/PanelList.svelte';
  import WebServerSettings, {
    webSettingsEntry,
  } from '../features/settings/WebServerSettings.svelte';
  import DesktopSettings, {
    desktopSettingsEntry,
  } from '../features/settings/DesktopSettings.svelte';
  import ShortcutSettings from '../features/settings/ShortcutSettings.svelte';
  import PushSettings, { pushSettingsEntry } from '../features/settings/PushSettings.svelte';

  import type { PanelNotices } from '../features/profile/notices.svelte';
  let { dir, configError, notices }: { dir: string; configError?: string; notices: PanelNotices } =
    $props();
  const empty = readable(null);
  const profileStores = $derived(configError ? null : getDirStores(dir));
  const argsStore = $derived(profileStores?.args ?? empty);
  const panelsStore = $derived(profileStores?.panels ?? empty);

  import DeviceSettings from '../features/settings/DeviceSettings.svelte';
  // svelte-ignore state_referenced_locally
  const profileDraft = getProfileDraft(dir);
  const args = $derived($argsStore ?? {});
  // 结构化设置面板（page == 'settings'）
  const settingsPanels = $derived(
    ($panelsStore?.panels ?? []).filter((p) => p.page === 'settings'),
  );
  const anchorPrefix = 'settings-panel-';
  const hasDesktopSettings = !!window.yabDesktop?.getCloseAction;
  const globalDirectory = $derived([
    { ...webSettingsEntry, attention: webSettings.pending },
    ...(hasDesktopSettings ? [desktopSettingsEntry] : []),
  ]);
  const sections = $derived([
    {
      id: 'profile-settings',
      label: '设备与运行',
      attention: !configError && !!shortcutSettings(dir)?.error,
    },
    {
      id: 'push-settings',
      label: pushSettingsEntry.label,
      directory: configError ? undefined : [pushSettingsEntry],
    },
    {
      id: 'task-settings',
      label: '任务与功能',
      unread: settingsPanels.some((p) => notices.get(p.id)?.unread),
      directory: configError ? undefined : panelDirectory(settingsPanels, anchorPrefix, notices),
    },
    {
      id: 'global-settings',
      label: '应用全局设置',
      directory: globalDirectory,
      attention: webSettings.pending,
    },
  ] as const);
</script>

<DeviceSettings {dir} {argsStore}>
  {#snippet children(deviceCards, deviceResults)}
    <SectionPage
      title="设置"
      className="settings-page"
      {sections}
      label="设置分类"
      responsive
      openOnDirectorySelect
      auxiliaryFor={(section) => section.id === 'profile-settings' && !configError}
    >
      {#snippet auxiliary()}
        {@render deviceResults(true)}
      {/snippet}
      {#snippet children(section, expanded)}
        {#if section.id === 'global-settings'}
          <WebServerSettings
            bind:open={
              () => expanded.get(webSettingsEntry.id) ?? webSettingsEntry.defaultOpen,
              (open) => expanded.set(webSettingsEntry.id, open)
            }
          />
          {#if hasDesktopSettings}
            <DesktopSettings
              bind:open={
                () => expanded.get(desktopSettingsEntry.id) ?? desktopSettingsEntry.defaultOpen,
                (open) => expanded.set(desktopSettingsEntry.id, open)
              }
            />
          {/if}
        {:else if configError}
          <p class="config-error" role="alert">{configError}</p>
        {:else}
          <fieldset
            class="section-cards"
            disabled={!$connected || !$argsStore}
            oninputcapture={(event) => trackInput(dir, event)}
          >
            {#if section.id === 'profile-settings'}
              {@render deviceCards(expanded)}
              {#key dir}
                <ShortcutSettings
                  {dir}
                  bind:open={
                    () => expanded.get('shortcut') ?? true, (open) => expanded.set('shortcut', open)
                  }
                />
              {/key}
            {:else if section.id === 'push-settings'}
              <PushSettings
                {dir}
                {args}
                editor={profileDraft.push}
                bind:open={
                  () => expanded.get(pushSettingsEntry.id) ?? pushSettingsEntry.defaultOpen,
                  (open) => expanded.set(pushSettingsEntry.id, open)
                }
              />
            {:else}
              <PanelList {dir} {args} panels={settingsPanels} {expanded} {anchorPrefix} {notices} />
            {/if}
          </fieldset>
        {/if}
      {/snippet}
    </SectionPage>
  {/snippet}
</DeviceSettings>

<style>
  .config-error {
    overflow-wrap: anywhere;
  }
</style>
