<script lang="ts">
  import { readable } from 'svelte/store';
  import { api } from '../api';
  import { connected, getDirStores, meta } from '../stores';
  import { toast } from '../toast';
  import { getProfileDraft, globalDraft } from '../settings-drafts.svelte';
  import { t, tNow } from '../i18n';
  import SectionPage from '../components/SectionPage.svelte';
  import SectionPanel from '../components/SectionPanel.svelte';
  import Switch from '../components/Switch.svelte';
  import TextField from '../components/TextField.svelte';
  import PanelAccordion from '../components/fields/PanelAccordion.svelte';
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

  const SECTIONS: Section[] = [
    {
      title: '游戏服务器与设备',
      adb: true,
      hint: '游戏服务器决定使用哪个版本的游戏，与设备类型无关。可以连接真机、模拟器或 redroid（容器安卓设备）。',
      fields: [
        { key: 'server', label: '游戏服务器', kind: 'select', optKey: 'servers' },
        {
          key: 'adbIP',
          label: '设备地址或序列号',
          kind: 'text',
          hint: '网络设备填写地址；已连接的真机也可以填写序列号，并将端口留空。',
        },
        {
          key: 'adbPort',
          label: '设备端口',
          kind: 'text',
          placeholder: '通常为 5555，以设备实际配置为准',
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

  const sections = [
    { id: 'profile-settings', label: '设备与运行' },
    { id: 'push-settings', label: '推送通知' },
    { id: 'task-settings', label: '任务与功能' },
    { id: 'global-settings', label: '应用全局设置' },
  ] as const;
  type SectionId = (typeof sections)[number]['id'];
  let activeSection = $state<SectionId>('profile-settings');
  const isGlobal = $derived(activeSection === 'global-settings');
  const formId = $props.id();
  let pushSettings = $state<PushSettings>();
  let webSettings = $state<WebServerSettings>();
  let desktopSettings = $state<DesktopSettings>();
  // 外层按配置目录重新挂载此页。
  // svelte-ignore state_referenced_locally
  const profileDraft = getProfileDraft(dir);
  const saving = $derived(profileDraft.saving || globalDraft.saving);
  const args = $derived({ ...$argsStore, ...profileDraft.fields });
  const profileChanged = $derived(
    Object.keys(profileDraft.fields).length > 0 || !!profileDraft.push,
  );
  const globalChanged = $derived(!!globalDraft.web || !!globalDraft.closeAction);
  const changed = $derived(isGlobal ? globalChanged : profileChanged);
  const canSave = $derived(
    changed &&
      !saving &&
      (isGlobal
        ? !globalDraft.web || ($connected && !!globalDraft.webSettings)
        : $connected && !!$argsStore && !configError && !pushSettings?.isTesting()),
  );

  function stage(key: string, value: unknown): void {
    const current = $argsStore?.[key];
    const unchanged =
      value === current || (typeof value === 'string' && value === String(current ?? ''));
    if (unchanged) delete profileDraft.fields[key];
    else profileDraft.fields[key] = value;
  }

  async function save(): Promise<void> {
    if (!canSave) return;
    const scope = isGlobal ? globalDraft : profileDraft;
    scope.saving = true;
    try {
      if (scope === globalDraft) {
        const web = webSettings;
        const desktop = desktopSettings;
        if ((await web?.save()) === false || (await desktop?.save()) === false) return;
        toast('success', tNow()('设置已保存'));
        return;
      }
      const values = { ...profileDraft.fields };
      const channels = pushSettings?.changedChannels();
      if (channels) values.push_onepush = channels;
      const result = await api.config.save(dir, values);
      if (result === undefined) return;
      profileDraft.fields = {};
      profileDraft.push = undefined;
      toast(
        'success',
        tNow()(channels ? '推送设置已保存；正在运行的配置需停止后重新启动。' : '设置已保存'),
      );
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error));
    } finally {
      scope.saving = false;
    }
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

  function pickAdb(addr: string): void {
    const match = addr.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    const host = match ? (match[1] ?? match[2]) : addr;
    const port = match?.[3] ?? '';
    stage('adbIP', host);
    stage('adbPort', port);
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

<SectionPage
  title="设置"
  className="settings-page"
  {sections}
  active={activeSection}
  label="设置分类"
  onselect={(id) => (activeSection = id)}
>
  {#snippet actions()}
    <div class="save-actions">
      <span class="dim" role="status">{changed ? $t('有未保存的更改') : ''}</span>
      <button class="btn primary" type="submit" form={formId} disabled={!canSave}>
        {saving ? $t('保存中…') : $t('保存')}
      </button>
    </div>
  {/snippet}

  <form
    id={formId}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <fieldset class="section-cards" disabled={saving || !$argsStore} hidden={isGlobal}>
      {#if configError}
        <p class="config-error" role="alert">{configError}</p>
      {/if}
      <SectionPanel id="profile-settings" active={activeSection === 'profile-settings'}>
        {#if !configError}
          {#each SECTIONS as sec (sec.title)}
            <section class="card sec settings-card">
              <h2>{$t(sec.title)}</h2>
              {#if sec.hint}
                <p class="hint">{$t(sec.hint)}</p>
              {/if}
              {#each sec.fields as f (f.key)}
                {@const descriptionId = f.hint ? formId + '-' + f.key + '-help' : undefined}
                {#if f.kind === 'switch'}
                  <div class="form-field switch-field">
                    <label class="form-field-label" for={f.key}>{$t(f.label)}</label>
                    <Switch
                      id={f.key}
                      label={f.label}
                      checked={Boolean(args[f.key])}
                      onchange={(v) => stage(f.key, v)}
                    />
                  </div>
                {:else}
                  <div class="form-field">
                    <label class="form-field-label" for={f.key}>{$t(f.label)}</label>
                    <div class="form-field-control">
                      {#if f.kind === 'select'}
                        <select
                          id={f.key}
                          class="input"
                          aria-describedby={descriptionId}
                          value={String(args[f.key] ?? '')}
                          onchange={(event) => stage(f.key, event.currentTarget.value)}
                        >
                          <option value="" disabled>{$t('请选择')}</option>
                          {#each optEntries(f, $meta) as [value, label] (value)}
                            <option {value}>{$t(label)}</option>
                          {/each}
                        </select>
                      {:else}
                        <TextField
                          id={f.key}
                          {descriptionId}
                          value={args[f.key]}
                          immediate
                          onSave={(raw) => stage(f.key, raw)}
                          placeholder={f.placeholder ? $t(f.placeholder) : undefined}
                        />
                      {/if}
                      {#if f.hint}<p id={descriptionId} class="hint">{$t(f.hint)}</p>{/if}
                    </div>
                  </div>
                {/if}
              {/each}
              {#if sec.adb}
                <div class="adb-tools">
                  <button
                    class="btn primary"
                    type="button"
                    disabled={connecting || searching}
                    onclick={connectAdb}
                  >
                    {connecting ? $t('连接中…') : $t('连接设备')}
                  </button>
                  <button
                    class="btn"
                    type="button"
                    disabled={searching || connecting}
                    onclick={searchAdb}
                  >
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
            </section>
          {/each}
        {/if}
      </SectionPanel>

      <SectionPanel id="push-settings" active={activeSection === 'push-settings'}>
        {#if !configError}
          <PushSettings
            {dir}
            {args}
            {stage}
            bind:draft={profileDraft.push}
            bind:this={pushSettings}
          />
        {/if}
      </SectionPanel>

      <SectionPanel id="task-settings" active={activeSection === 'task-settings'}>
        {#if !configError}
          {#each settingsPanels as p (p.id)}
            <PanelAccordion {dir} panel={p} {args} {stage} blockActions={profileChanged} />
          {/each}
        {/if}
      </SectionPanel>
    </fieldset>

    <SectionPanel id="global-settings" active={activeSection === 'global-settings'}>
      <fieldset class="section-cards" disabled={saving}>
        <WebServerSettings
          bind:draft={globalDraft.web}
          bind:info={globalDraft.webSettings}
          bind:this={webSettings}
        />
        <DesktopSettings
          bind:draft={globalDraft.closeAction}
          bind:saved={globalDraft.savedCloseAction}
          bind:this={desktopSettings}
        />
      </fieldset>
    </SectionPanel>
  </form>
</SectionPage>

<style>
  .save-actions {
    display: flex;
    align-items: center;
    gap: 12px;
    justify-content: flex-end;
    flex-wrap: wrap;
    text-align: end;
  }
  .save-actions .btn {
    flex: none;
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
