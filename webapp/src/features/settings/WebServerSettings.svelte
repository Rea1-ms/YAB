<script module lang="ts">
  import type { DirectoryEntry } from '../../shared/ui/SectionDirectory.svelte';

  const addressGroup = { id: 'settings-web-address', label: '当前访问地址' };
  const listenerGroup = { id: 'settings-web-listener', label: '监听地址' };
  export const webSettingsEntry = {
    id: 'settings-web',
    label: '网页访问',
    defaultOpen: true,
    groups: [addressGroup, listenerGroup],
  } satisfies DirectoryEntry;
</script>

<script lang="ts">
  import { api } from '../../shared/api/api';
  import { webSettings } from './settings-notices.svelte';
  import { useAutoSave } from '../../shared/utils/auto-save';
  import { connected } from '../../shared/api/connection';

  import { toast } from '../../shared/utils/toast';
  import { t, tNow } from '../../shared/i18n';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';
  import SaveStatus from '../../shared/ui/SaveStatus.svelte';
  import Icon from '../../shared/ui/Icon.svelte';

  let { open = $bindable(webSettingsEntry.defaultOpen) }: { open?: boolean } = $props();

  interface AddressDraft {
    host: string;
    port: string;
  }

  let draft = $state<AddressDraft>();
  const info = $derived(webSettings.info);
  const disabled = $derived(!info || !$connected || webSettings.error !== undefined);
  const autoSave = useAutoSave();
  const host = $derived(draft?.host ?? info?.saved.host ?? '127.0.0.1');
  const port = $derived(draft?.port ?? String(info?.saved.port ?? 22267));
  const invalidPort = $derived(!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535);
  const address = window.location.origin;
  let addressLink: HTMLAnchorElement;
  function edit(host: string, port: string): void {
    draft = { host, port };
  }
  function commit(): void {
    if (!draft || !info) return;
    if (invalidPort) return;

    const current = draft;
    void autoSave.commit(async () => {
      const host = current.host.trim();
      const port = Number(current.port);
      if (host !== info?.saved.host || port !== info.saved.port) {
        const result = await api.web.save(host, port);
        if (!result) return false;
        webSettings.accept(result);
      }
      if (draft === current) draft = undefined;
      return true;
    });
  }

  async function copyAddress(): Promise<void> {
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      // Plain HTTP on a LAN cannot use the Clipboard API.
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(addressLink);
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (!document.execCommand('copy')) {
        toast('info', tNow()('请手动复制已选中的地址'));
        return;
      }
      selection?.removeAllRanges();
    }
    toast('success', tNow()('已复制地址'));
  }
</script>

<AccordionCard
  title={webSettingsEntry.label}
  tip="适用于所有配置，修改自动保存，重启应用后生效。"
  className="web-settings"
  anchorId={webSettingsEntry.id}
  attention={webSettings.pending}
  bind:open
>
  {#if webSettings.error !== undefined}
    <div role="status">
      {$t('无法读取网页服务设置，请刷新。')}
      {webSettings.error}
      <button
        class="btn"
        type="button"
        disabled={!$connected || webSettings.loading}
        onclick={() => webSettings.refresh()}
      >
        {$t('刷新')}
      </button>
    </div>
  {/if}
  <div class="address form-field" id={addressGroup.id} tabindex="-1">
    <span class="form-field-label">{$t(addressGroup.label)}</span>
    <div class="form-field-control">
      <div class="address-row input">
        <a class="mono" href={address} bind:this={addressLink} target="_blank" rel="noreferrer">
          {address}
        </a>
        <button
          class="btn copy"
          type="button"
          title={$t('复制地址')}
          aria-label={$t('复制地址')}
          onclick={copyAddress}
        >
          <Icon name="copy" />
        </button>
      </div>
      {#if info?.active}
        <p class="hint">{$t('当前监听：')}{info.active.host}:{info.active.port}</p>
      {/if}
    </div>
  </div>
  <div class="form-field" id={listenerGroup.id} tabindex="-1">
    <label class="form-field-label" for="web-listen-host">{$t(listenerGroup.label)}</label>
    <div class="form-field-control">
      <input
        id="web-listen-host"
        class="input"
        value={host}
        oninput={(event) => edit(event.currentTarget.value, port)}
        placeholder="127.0.0.1"
        onchange={commit}
        onkeydown={(event) => {
          if (event.key === 'Enter' && !event.isComposing) event.currentTarget.blur();
        }}
        {disabled}
      />
      <p class="hint">{$t('127.0.0.1 仅允许本机访问；0.0.0.0 允许局域网访问。')}</p>
      <p class="hint">{$t('局域网访问需要先通过 BAAS_WEBUI_TOKEN 环境变量设置访问密码。')}</p>
    </div>
  </div>
  <div class="form-field">
    <label class="form-field-label" for="web-listen-port">{$t('网页端口')}</label>
    <div class="form-field-control">
      <input
        id="web-listen-port"
        class="input"
        type="text"
        inputmode="numeric"
        aria-invalid={invalidPort}
        aria-describedby={invalidPort ? 'web-port-error' : undefined}
        value={port}
        oninput={(event) => edit(host, event.currentTarget.value)}
        onchange={commit}
        onkeydown={(event) => {
          if (event.key === 'Enter' && !event.isComposing) event.currentTarget.blur();
        }}
        {disabled}
      />
      {#if invalidPort}
        <p class="hint" id="web-port-error" role="status" style:color="var(--danger)">
          {$t('端口需要填写 1 至 65535 的整数')}
        </p>
      {/if}
      {#if info?.port_override}
        <p class="notice">
          {$t('当前端口由 BAAS_DESKTOP_PORT 环境变量覆盖，移除后才使用此设置。')}
        </p>
      {/if}
      {#if webSettings.pending}
        <p class="notice">{$t('设置已更改，重启应用后生效。')}</p>
      {/if}
    </div>
  </div>
  {#if !invalidPort}<SaveStatus queue={autoSave} />{/if}
</AccordionCard>

<style>
  .address-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-12);
    padding: 0 var(--space-5) 0 var(--space-10);
  }
  a {
    color: var(--accent);
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .copy {
    display: grid;
    place-items: center;
    padding: var(--space-6);
    flex: none;
  }
  .notice {
    margin: 0;
    font-size: var(--font-size-caption);
    color: var(--muted);
    line-height: var(--line-body);
    overflow-wrap: anywhere;
  }
</style>
