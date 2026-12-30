<script lang="ts">
  import { readable } from 'svelte/store';
  import { MediaQuery, type SvelteMap } from 'svelte/reactivity';
  import { useAutoSaveScope, useFlushAutoSaves } from '../auto-save';
  import { api } from '../api';
  import { trackInput } from '../features/profile/input';
  import { connected, getDirStores, meta, setConfigFields, setConfigValue } from '../stores';
  import { toast } from '../toast';
  import { getProfileDraft } from '../settings-drafts.svelte';
  import { shortcutSettings, webSettings } from '../settings-notices.svelte';
  import { t, tNow } from '../i18n';
  import AccordionCard from '../components/AccordionCard.svelte';
  import SectionPage from '../components/SectionPage.svelte';
  import Switch from '../components/Switch.svelte';
  import TextField from '../components/TextField.svelte';
  import PanelList, { panelDirectory } from '../components/fields/PanelList.svelte';
  import WebServerSettings, { webSettingsEntry } from '../components/WebServerSettings.svelte';
  import DesktopSettings, { desktopSettingsEntry } from '../components/DesktopSettings.svelte';
  import ShortcutSettings from '../components/ShortcutSettings.svelte';
  import PushSettings, { pushSettingsEntry } from '../components/PushSettings.svelte';
  import type { Meta } from '../types';

  import type { PanelNotices } from '../notices.svelte';
  let { dir, configError, notices }: { dir: string; configError?: string; notices: PanelNotices } =
    $props();
  const empty = readable(null);
  const profileStores = $derived(configError ? null : getDirStores(dir));
  const argsStore = $derived(profileStores?.args ?? empty);
  const panelsStore = $derived(profileStores?.panels ?? empty);

  type OptKey =
    'then_options' | 'screenshot_methods' | 'control_methods' | 'servers' | 'multi_emulator_names';

  interface FieldDef {
    key: string;
    label: string;
    kind: 'text' | 'switch' | 'select';
    optKey?: OptKey;
    options?: [string, string][];
    hint?: string;
    placeholder?: string;
  }

  interface Section {
    title: string;
    fields: FieldDef[];
    adb?: boolean;
    hint?: string;
  }

  const deviceAddress: FieldDef = {
    key: 'adbIP',
    label: '设备地址或序列号',
    kind: 'text',
    hint: '网络设备填写地址；已连接的真机也可以填写序列号，并将端口留空。',
  };
  const devicePort: FieldDef = {
    key: 'adbPort',
    label: '设备端口',
    kind: 'text',
    placeholder: '5555',
  };

  const SECTIONS: Section[] = [
    {
      title: '游戏服务器与设备',
      adb: true,
      hint: '游戏服务器决定使用哪个版本的游戏，与设备类型无关。可以连接真机、模拟器或 redroid（容器安卓设备）。',
      fields: [
        { key: 'server', label: '游戏服务器', kind: 'select', optKey: 'servers' },
        {
          key: 'android_global_ocr_language',
          label: '安卓国际服识别语言',
          kind: 'select',
          options: [
            ['auto', '跟随游戏语言'],
            ['en-us', 'English'],
            ['zh-tw', '繁體中文'],
            ['ko-kr', '한국어'],
          ],
        },
      ],
    },
    {
      title: '脚本相关',
      fields: [
        { key: 'screenshot_interval', label: '截图间隔', kind: 'text', hint: '请填写您的截图间隔' },
        { key: 'autostart', label: '启动Baas后直接运行', kind: 'switch' },
        { key: 'then', label: '完成后', kind: 'select', optKey: 'then_options' },
        {
          key: 'screenshot_method',
          label: '截图方式',
          kind: 'select',
          optKey: 'screenshot_methods',
          hint: '通用安卓设备可先用 adb（通用截图）或 scrcpy（投屏截图）；nemu（MuMu 专用截图）仅适用于对应的本机模拟器。',
        },
        {
          key: 'control_method',
          label: '控制方式',
          kind: 'select',
          optKey: 'control_methods',
          hint: '通用安卓设备可先用 adb（通用触控）；maatouch（触控服务）需要设备支持。',
        },
      ],
    },
    {
      title: '模拟器启动设置',
      hint: '这部分只用于自动打开本机模拟器。使用真机或 redroid（容器安卓设备）时保持关闭，无需填写模拟器路径。',
      fields: [
        { key: 'open_emulator_stat', label: '启动Baas时打开模拟器', kind: 'switch' },
        { key: 'emulator_wait_time', label: '等待时间（秒）', kind: 'text' },
        { key: 'emulatorIsMultiInstance', label: '模拟器多开', kind: 'switch' },
        {
          key: 'program_address',
          label: '模拟器路径',
          kind: 'text',
          placeholder: '例如 D:\\MuMu\\shell\\MuMuPlayer.exe',
        },
        {
          key: 'multiEmulatorName',
          label: '多开模拟器类型',
          kind: 'select',
          optKey: 'multi_emulator_names',
        },
        { key: 'emulatorMultiInstanceNumber', label: '多开编号', kind: 'text' },
      ],
    },
  ];

  useAutoSaveScope();
  const flushFields = useFlushAutoSaves();
  const formId = $props.id();
  // svelte-ignore state_referenced_locally
  const profileDraft = getProfileDraft(dir);
  const args = $derived($argsStore ?? {});

  function updateField(key: string, value: unknown): Promise<boolean> {
    return setConfigValue(dir, key, value);
  }

  /** 拉取下拉选项：multi_emulator_names 用中文显示名，其余原样 */
  function optEntries(f: FieldDef, m: Meta | null): [string, string][] {
    if (f.options) return f.options;
    if (!f.optKey || !m) return [];
    if (f.optKey === 'multi_emulator_names') return Object.entries(m.multi_emulator_names ?? {});
    return (m[f.optKey] ?? []).map((o) => [o, o] as [string, string]);
  }

  // —— adb 地址检测 ——
  let searching = $state(false);
  let connecting = $state(false);
  let searchFailed = $state(false);
  let adbResults = $state<string[] | null>(null);
  const wideDevices = new MediaQuery('(min-width: 1440px)');
  const currentSerial = $derived.by(() => {
    const host = String(args.adbIP ?? '').trim();
    const port = String(args.adbPort ?? '').trim();
    if (!host || !port) return host || port;
    const unbracketed = host.replace(/^\[|\]$/g, '');
    return unbracketed.includes(':') ? `[${unbracketed}]:${port}` : `${unbracketed}:${port}`;
  });
  const currentDeviceOnline = $derived.by(
    () => $connected && (adbResults?.includes(currentSerial) ?? false),
  );
  const deviceStatus = $derived.by(() => {
    if (!$connected) return '后端未连接';
    if (connecting) return '连接中…';
    if (searching) return '刷新中…';
    if (searchFailed) return '无法刷新设备列表';
    if (!adbResults) return '尚未刷新设备列表';
    if (currentDeviceOnline) return '当前设备在线';
    if (!adbResults.length) return '未发现在线设备';
    return '当前设备不在在线列表中';
  });

  async function searchAdb(): Promise<void> {
    searching = true;
    try {
      const devices = await api.devices.list();
      searchFailed = devices === undefined;
      adbResults = devices ?? null;
    } finally {
      searching = false;
    }
  }

  async function pickAdb(addr: string): Promise<void> {
    if (!(await flushFields())) return;
    const match = addr.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    const host = match ? (match[1] ?? match[2]) : addr;
    const port = match?.[3] ?? '';
    if (!(await setConfigFields(dir, { adbIP: host, adbPort: port }))) return;
    toast(
      'success',
      tNow()('已选择设备：{0}').replace('{0}', () => addr),
    );
  }

  async function connectAdb(
    event: SubmitEvent & { currentTarget: HTMLFormElement },
  ): Promise<void> {
    event.preventDefault();
    if (searching || connecting) return;
    const address = new FormData(event.currentTarget);
    connecting = true;
    try {
      if (!(await flushFields())) return;
      const result = await api.devices.connect(
        String(address.get('adbIP') ?? ''),
        String(address.get('adbPort') ?? ''),
      );
      if (result) {
        toast(
          'success',
          tNow()('设备已连接：{0}').replace('{0}', () => result.serial),
        );
        await searchAdb();
      }
    } finally {
      connecting = false;
    }
  }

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

{#snippet deviceCards(expanded: SvelteMap<string, boolean>)}
  {#each SECTIONS as sec, index (sec.title)}
    <AccordionCard
      title={sec.title}
      tip={sec.hint}
      bind:open={
        () => expanded.get(sec.title) ?? index === 0, (open) => expanded.set(sec.title, open)
      }
    >
      {#each sec.fields as f (f.key)}
        {#if f.key !== 'android_global_ocr_language' || ['国际服', '国际服青少年', '韩国ONE'].includes(String(args.server))}
          {@render deviceField(f)}
        {/if}
      {/each}
      {#if sec.adb}
        <form onsubmit={connectAdb}>
          <div class="device-address-layout">
            <div class="device-address">
              {@render deviceField(deviceAddress)}
              {@render deviceField(devicePort)}
            </div>
          </div>
          <div class="adb-tools">
            <button class="btn primary" type="submit" disabled={connecting || searching}>
              {connecting ? $t('连接中…') : $t('连接设备')}
            </button>
            {#if !wideDevices.current}
              {@render refreshButton('btn')}
            {/if}
          </div>
        </form>
        {#if !wideDevices.current}
          {@render deviceResults(false)}
        {/if}
      {/if}
    </AccordionCard>
  {/each}
{/snippet}

{#snippet refreshButton(className: string)}
  <button
    class={className}
    type="button"
    disabled={searching || connecting || !$connected || !$argsStore}
    onclick={searchAdb}
  >
    {searching ? $t('刷新中…') : $t('刷新设备列表')}
  </button>
{/snippet}

{#snippet deviceResults(inSidebar: boolean)}
  <aside
    class="device-results"
    class:card={inSidebar}
    class:in-sidebar={inSidebar}
    aria-label={$t('已发现设备')}
  >
    {#if inSidebar}
      <div class="device-results-header">
        <h2>{$t('已发现设备')}</h2>
        {@render refreshButton('mini device-refresh')}
      </div>
    {/if}
    <p role="status" class:online={currentDeviceOnline} class:empty={!adbResults?.length}>
      {#if inSidebar || adbResults || searching || connecting || searchFailed}
        {$t(deviceStatus)}
      {/if}
    </p>
    {#if $connected && adbResults?.length}
      <ul>
        {#each adbResults as addr (addr)}
          <li>
            <button
              class="btn"
              type="button"
              title={$t('点击选择设备')}
              aria-current={currentSerial === addr ? 'true' : undefined}
              disabled={searching || connecting || !$argsStore}
              onclick={() => pickAdb(addr)}
            >
              {addr}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </aside>
{/snippet}

{#snippet deviceField(field: FieldDef)}
  {@const descriptionId = field.hint ? formId + '-' + field.key + '-help' : undefined}
  <div class="form-field" class:switch-field={field.kind === 'switch'}>
    <label class="form-field-label" for={field.key}>{$t(field.label)}</label>
    {#if field.kind === 'switch'}
      <Switch
        id={field.key}
        label={field.label}
        checked={Boolean(args[field.key])}
        onchange={(value) => void updateField(field.key, value)}
      />
    {:else}
      <div class="form-field-control">
        {#if field.kind === 'select'}
          <select
            id={field.key}
            class="input"
            aria-describedby={descriptionId}
            value={String(args[field.key] ?? '')}
            onchange={(event) => void updateField(field.key, event.currentTarget.value)}
          >
            <option value="" disabled>{$t('请选择')}</option>
            {#each optEntries(field, $meta) as [value, label] (value)}
              <option {value}>{$t(label)}</option>
            {/each}
          </select>
        {:else}
          <TextField
            id={field.key}
            name={field.key}
            {descriptionId}
            value={args[field.key]}
            onSave={(value) => updateField(field.key, value)}
            placeholder={field.placeholder ? $t(field.placeholder) : undefined}
          />
        {/if}
        {#if field.hint}<p id={descriptionId} class="hint">{$t(field.hint)}</p>{/if}
      </div>
    {/if}
  </div>
{/snippet}

<style>
  .device-address-layout {
    container-type: inline-size;
  }
  .device-address {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(96px, 1fr);
    align-items: start;
    gap: 0 12px;
  }
  @container (max-width: 320px) {
    .device-address {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .adb-tools {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .device-results {
    min-width: 0;
  }
  .device-results.in-sidebar {
    padding: 14px;
  }
  .device-results-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .device-results h2 {
    margin: 0;
    font-size: 14px;
  }
  .device-refresh {
    min-height: 28px;
  }
  .device-results p {
    margin: 10px 0 0;
    color: var(--muted);
    font-size: 13px;
  }
  .device-results p:empty {
    margin: 0;
  }
  .device-results p.online {
    color: var(--ok);
  }
  .device-results.in-sidebar p.empty {
    min-height: 64px;
    display: grid;
    align-content: center;
    padding: 10px;
    text-align: center;
    border: 1px dashed var(--border);
    border-radius: 7px;
  }
  .device-results ul {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0 0;
    padding: 0;
    list-style: none;
  }
  .device-results li {
    min-width: 0;
  }
  .device-results .btn {
    max-width: 100%;
    overflow-wrap: anywhere;
    text-align: start;
  }
  .device-results .btn[aria-current='true'] {
    border-color: var(--accent);
    color: var(--accent);
  }
  .device-results.in-sidebar ul {
    flex-direction: column;
  }
  .device-results.in-sidebar .btn {
    width: 100%;
  }
  .config-error {
    overflow-wrap: anywhere;
  }
</style>
