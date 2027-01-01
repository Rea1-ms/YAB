<script lang="ts">
  import { sectionBreakpoints } from '../../shared/ui/layout';
  import { MediaQuery, type SvelteMap } from 'svelte/reactivity';
  import { useAutoSaveScope, useFlushAutoSaves } from '../../shared/utils/auto-save';
  import { api } from '../../shared/api/api';
  import { connected, meta } from '../../shared/api/connection';
  import { editor, setConfigFields, setConfigValue } from '../profile/stores';
  import { toast } from '../../shared/utils/toast';
  import { t, tNow } from '../../shared/i18n';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';
  import Switch from '../../shared/ui/Switch.svelte';
  import TextField from '../../shared/ui/TextField.svelte';

  import type { Snippet } from 'svelte';
  import type { Readable } from 'svelte/store';
  import type { ConfigArgs, ConfigKey } from '../../shared/api/types';
  import { type FieldDef, deviceAddress, devicePort, SECTIONS, optEntries } from './devices';
  let {
    dir,
    argsStore,
    children,
  }: {
    dir: string;
    argsStore: Readable<ConfigArgs | null>;
    children: Snippet<[Snippet<[SvelteMap<string, boolean>]>, Snippet<[boolean]>]>;
  } = $props();
  useAutoSaveScope();
  const flushFields = useFlushAutoSaves();
  const formId = $props.id();
  const args = $derived($argsStore ?? {});

  function updateField(key: ConfigKey, value: unknown): Promise<boolean> {
    return setConfigValue(dir, key, value);
  }

  // —— adb 地址检测 ——
  let searching = $state(false);
  let connecting = $state(false);
  let searchFailed = $state(false);
  let adbResults = $state<string[] | null>(null);
  const wideDevices = new MediaQuery(sectionBreakpoints.auxiliary);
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
</script>

{@render children(deviceCards, deviceResults)}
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
        {#if
          f.key !== 'android_global_ocr_language' ||
          ['国际服', '国际服青少年', '韩国ONE'].includes(String(args.server))
        }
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
    class={['device-results', { card: inSidebar, 'in-sidebar': inSidebar }]}
    aria-label={$t('已发现设备')}
  >
    {#if inSidebar}
      <div class="device-results-header">
        <h2>{$t('已发现设备')}</h2>
        {@render refreshButton('mini device-refresh')}
      </div>
    {/if}
    <p role="status" class={{ online: currentDeviceOnline, empty: !adbResults?.length }}>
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
  {const descriptionId = $derived(field.hint ? formId + '-' + field.key + '-help' : undefined)}
  <div class={['form-field', { 'switch-field': field.kind === 'switch' }]}>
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
            recovered={editor(dir).getDraftText(field.key)}
            onEdit={(raw) => editor(dir).trackDraft(field.key, raw, raw)}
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
    gap: 0 var(--space-12);
  }
  @container (max-width: 320px) {
    .device-address {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .adb-tools {
    display: flex;
    gap: var(--space-8);
    flex-wrap: wrap;
    margin-top: var(--space-8);
  }
  .device-results {
    min-width: 0;
  }
  .device-results.in-sidebar {
    padding: var(--space-14);
  }
  .device-results-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-8);
  }
  .device-results h2 {
    margin: 0;
    font-size: var(--font-size-body);
  }
  .device-refresh {
    min-height: var(--control-height-sm);
  }
  .device-results p {
    margin: var(--space-10) 0 0;
    color: var(--muted);
    font-size: var(--font-size-control);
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
    padding: var(--space-10);
    text-align: center;
    border: 1px dashed var(--border);
    border-radius: var(--radius-md);
  }
  .device-results ul {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6);
    margin: var(--space-10) 0 0;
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
</style>
