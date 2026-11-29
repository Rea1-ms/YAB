<script lang="ts">
  import { untrack } from 'svelte';
  import { api } from '../api';
  import { connected } from '../stores';
  import { toast } from '../toast';
  import { t, tNow } from '../i18n';
  import Icon from './Icon.svelte';
  import type { WebSettingsDraft } from '../settings-drafts.svelte';
  import type { WebSettings } from '../types';

  let {
    draft = $bindable(),
    info = $bindable(),
  }: {
    draft?: WebSettingsDraft;
    info?: WebSettings;
  } = $props();
  const host = $derived(draft?.host ?? info?.saved.host ?? '127.0.0.1');
  const port = $derived(draft?.port ?? String(info?.saved.port ?? 22267));
  const address = window.location.origin;
  let addressLink: HTMLAnchorElement;
  function edit(host: string, port: string): void {
    draft =
      info && host.trim() === info.saved.host && port === String(info.saved.port)
        ? undefined
        : { host, port };
  }
  const pending = $derived(
    info?.active && (info.saved.host !== info.active.host || info.saved.port !== info.active.port),
  );

  $effect(() => {
    if (!$connected) return;
    const previous = untrack(() => info);
    let cancelled = false;
    void api.web.get().then((result) => {
      if (result && !cancelled && info === previous) info = result;
    });
    return () => {
      cancelled = true;
    };
  });

  export async function save(): Promise<boolean> {
    if (!draft) return true;
    if (!info) return false;
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      toast('error', tNow()('端口需要填写 1 至 65535 的整数'));
      return false;
    }
    const result = await api.web.save(host.trim(), Number(port));
    if (!result) return false;
    info = result;
    draft = undefined;
    return true;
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

<section class="card settings-card web-settings">
  <h2>{$t('网页访问')}</h2>
  <p class="hint">{$t('适用于所有配置，保存后重启应用生效。')}</p>
  <div class="address">
    <span class="hint">{$t('当前访问地址')}</span>
    <div class="address-row">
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
  </div>
  {#if info?.active}
    <p class="hint">{$t('当前监听：')}{info.active.host}:{info.active.port}</p>
  {/if}
  <div class="form-field">
    <label class="form-field-label" for="web-listen-host">{$t('监听地址')}</label>
    <div class="form-field-control">
      <input
        id="web-listen-host"
        class="input"
        value={host}
        oninput={(event) => edit(event.currentTarget.value, port)}
        placeholder="127.0.0.1"
        disabled={!info}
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
        value={port}
        oninput={(event) => edit(host, event.currentTarget.value)}
        disabled={!info}
      />
      {#if info?.port_override}
        <p class="notice">
          {$t('当前端口由 BAAS_DESKTOP_PORT 环境变量覆盖，移除后才使用此设置。')}
        </p>
      {:else if pending}
        <p class="notice">{$t('设置已更改，重启应用后生效。')}</p>
      {/if}
    </div>
  </div>
</section>

<style>
  .address {
    margin: 14px 0 8px;
  }
  .address-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 6px;
    padding: 4px 5px 4px 11px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }
  a {
    color: var(--accent);
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .copy {
    display: grid;
    place-items: center;
    padding: 6px;
    flex: none;
  }
  .notice {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
</style>
