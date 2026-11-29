<script lang="ts">
  import { readable } from 'svelte/store';
  import { api } from '../api';
  import { connected, getDirStores, meta, setConfigValue } from '../stores';
  import { toast } from '../toast';
  import { getProfileDraft } from '../settings-drafts.svelte';
  import { t, tNow } from '../i18n';
  import AccordionCard from '../components/AccordionCard.svelte';
  import SectionPage from '../components/SectionPage.svelte';
  import Switch from '../components/Switch.svelte';
  import TextField from '../components/TextField.svelte';
  import PanelList from '../components/fields/PanelList.svelte';
  import WebServerSettings from '../components/WebServerSettings.svelte';
  import DesktopSettings from '../components/DesktopSettings.svelte';
  import PushSettings from '../components/PushSettings.svelte';
  import type { Meta } from '../types';

  let { dir, configError }: { dir: string; configError?: string } = $props();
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
      fields: [{ key: 'server', label: '游戏服务器', kind: 'select', optKey: 'servers' }],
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

  const sections = [
    { id: 'profile-settings', label: '设备与运行' },
    { id: 'push-settings', label: '推送通知' },
    { id: 'task-settings', label: '任务与功能' },
    { id: 'global-settings', label: '应用全局设置' },
  ] as const;
  const formId = $props.id();
  // svelte-ignore state_referenced_locally
  const profileDraft = getProfileDraft(dir);
  const args = $derived($argsStore ?? {});

  function updateField(key: string, value: unknown): Promise<boolean> {
    return setConfigValue(dir, key, value);
  }

  /** 拉取下拉选项：multi_emulator_names 用中文显示名，其余原样 */
  function optEntries(f: FieldDef, m: Meta | null): [string, string][] {
    if (!f.optKey || !m) return [];
    if (f.optKey === 'multi_emulator_names') return Object.entries(m.multi_emulator_names ?? {});
    return (m[f.optKey] ?? []).map((o) => [o, o] as [string, string]);
  }

  // —— adb 地址检测 ——
  let searching = $state(false);
  let connecting = $state(false);
  let adbResults: string[] | null = $state(null);

  async function searchAdb(): Promise<void> {
    searching = true;
    try {
      const r = await api.devices.list();
      if (r !== undefined) {
        const list = Array.isArray(r) ? r : r == null ? [] : [r];
        adbResults = list.map((x) => String(x));
        if (adbResults.length === 0) {
          toast(
            'info',
            tNow()('暂未发现已连接设备。网络设备可以填写地址和端口后，点击“连接设备”。'),
          );
        }
      }
    } finally {
      searching = false;
    }
  }

  async function pickAdb(addr: string): Promise<void> {
    const match = addr.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    const host = match ? (match[1] ?? match[2]) : addr;
    const port = match?.[3] ?? '';
    if ((await api.config.save(dir, { adbIP: host, adbPort: port })) === undefined) return;
    toast(
      'success',
      tNow()('已选择设备：{0}').replace('{0}', () => addr),
    );
    adbResults = null;
  }

  async function connectAdb(): Promise<void> {
    connecting = true;
    try {
      const result = await api.devices.connect(
        String(args.adbIP ?? ''),
        String(args.adbPort ?? ''),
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
</script>

<SectionPage title="设置" className="settings-page" {sections} label="设置分类">
  {#snippet children(section)}
    {#if section.id === 'global-settings'}
      <WebServerSettings />
      <DesktopSettings />
    {:else if configError}
      <p class="config-error" role="alert">{configError}</p>
    {:else}
      <fieldset class="section-cards" disabled={!$connected || !$argsStore}>
        {#if section.id === 'profile-settings'}
          {@render deviceCards()}
        {:else if section.id === 'push-settings'}
          <PushSettings {dir} {args} editor={profileDraft.push} />
        {:else}
          <PanelList {dir} {args} panels={settingsPanels} />
        {/if}
      </fieldset>
    {/if}
  {/snippet}
</SectionPage>

{#snippet deviceCards()}
  {#each SECTIONS as sec, index (sec.title)}
    <AccordionCard title={sec.title} tip={sec.hint} defaultOpen={index === 0}>
      {#each sec.fields as f (f.key)}
        {@render deviceField(f)}
      {/each}
      {#if sec.adb}
        <div class="device-address-layout">
          <div class="device-address">
            {@render deviceField(deviceAddress)}
            {@render deviceField(devicePort)}
          </div>
        </div>
        <div class="adb-tools">
          <button
            class="btn primary"
            type="button"
            disabled={connecting || searching}
            onclick={connectAdb}
          >
            {connecting ? $t('连接中…') : $t('连接设备')}
          </button>
          <button class="btn" type="button" disabled={searching || connecting} onclick={searchAdb}>
            {searching ? $t('刷新中…') : $t('刷新设备列表')}
          </button>
          {#if adbResults}
            {#each adbResults as addr (addr)}
              <button
                class="chip"
                type="button"
                title={$t('点击选择设备')}
                onclick={() => pickAdb(addr)}
              >
                {addr}
              </button>
            {/each}
          {/if}
        </div>
      {/if}
    </AccordionCard>
  {/each}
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
  .config-error {
    overflow-wrap: anywhere;
  }
</style>
