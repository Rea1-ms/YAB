<script lang="ts">
  import { t } from '../../shared/i18n';
  import type { PushChannel, PushProvider } from '../../shared/api/types';
  import { isSensitive } from '../../shared/utils/privacy';
  import { collapse } from '../../shared/utils/motion';
  import Icon from '../../shared/ui/Icon.svelte';

  let {
    channel,
    index,
    provider,
    busy,
    expanded,
    ontoggle,
    extra,
    flush,
    onparam,
    onproxy,
    onextra,
  }: {
    channel: PushChannel;
    index: number;
    provider?: PushProvider;
    busy: boolean;
    expanded: boolean;
    ontoggle: () => void;
    extra: string;
    flush: () => void;
    onparam: (key: string, value: string) => void;
    onproxy: (value: string) => void;
    onextra: (value: string) => void;
  } = $props();
  const id = $props.id();
  let editing = $state(false);

  const labels: Record<string, string> = {
    device_key: '设备密钥',
    endpoint: '服务地址',
    token: '访问令牌',
    webhook: '机器人地址',
    pushkey: '推送密钥',
    key: '密钥或机器人地址',
    sckey: '推送密钥',
    sctkey: '推送密钥',
    host: '邮件服务器',
    user: '邮箱账号',
    password: '邮箱密码或授权码',
    userid: '接收会话编号',
    corpid: '企业编号',
    corpsecret: '应用密钥',
    agentid: '应用编号',
    url: '服务地址',
    topic: '订阅主题',
    apikey: '访问密钥',
  };
</script>

{#if channel.provider !== 'system'}
  {#each provider?.required ?? [] as key (key)}
    <div class="form-field">
      <label class="form-field-label" for={`push-${index}-${key}`}>
        {$t(labels[key] ?? key)}
      </label>
      <div class="form-field-control">
        <input
          id={`push-${index}-${key}`}
          class="input"
          type={isSensitive(key) ? 'password' : 'text'}
          autocomplete="off"
          disabled={busy}
          value={String(channel.params[key] ?? '')}
          onchange={flush}
          oninput={(event) => onparam(key, event.currentTarget.value)}
        />
      </div>
    </div>
  {/each}
  {#if channel.provider !== 'smtp'}
    <div class="form-field">
      <label class="form-field-label" for={`push-proxy-${index}`}>{$t('代理地址')}</label>
      <div class="form-field-control">
        <input
          id={`push-proxy-${index}`}
          class="input"
          type="password"
          autocomplete="off"
          value={channel.proxy ?? ''}
          disabled={busy}
          placeholder="http://127.0.0.1:7890"
          onchange={flush}
          oninput={(event) => onproxy(event.currentTarget.value)}
        />
        <span class="hint">{$t('留空使用系统网络设置。')}</span>
      </div>
    </div>
  {/if}
  <div class="extra">
    <button
      class="extra-toggle"
      type="button"
      aria-expanded={!!expanded}
      aria-controls={expanded ? id + '-' + index : undefined}
      onclick={ontoggle}
    >
      <span class={['chevron', { open: expanded }]}>
        <Icon name="chevron" size={14} />
      </span>
      {$t('更多参数')}
    </button>
    {#if expanded}
      <div class="extra-content" id={id + '-' + index} transition:collapse>
        <p class="hint">{$t('以 JSON 对象填写可选参数，标题和正文由任务自动提供。')}</p>
        <p class="hint mono">
          {provider?.optional.join(', ')}
        </p>
        {#if channel.provider === 'telegram'}
          <p class="hint">{$t('自定义电报接口可填写 api_url，支持完整地址。')}</p>
        {:else if channel.provider === 'custom'}
          <p class="hint">{$t('自定义请求的 data 支持 {{title}} 和 {{content}} 占位符。')}</p>
        {/if}
        <textarea
          class="input extra-params"
          rows="4"
          aria-label={$t('更多参数')}
          disabled={busy}
          spellcheck="false"
          autocomplete="off"
          value={editing || extra === '{}' || !extra ? extra : '••••••'}
          onfocus={(event) => {
            editing = true;
            event.currentTarget.value = extra;
          }}
          onblur={() => (editing = false)}
          onchange={flush}
          oninput={(event) => onextra(event.currentTarget.value)}
        ></textarea>
      </div>
    {/if}
  </div>
{/if}

<style>
  .extra {
    margin: var(--space-6) 0 var(--space-12);
  }
  .extra-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--space-6);
    padding: var(--space-6) var(--space-2);
    border: 0;
    border-radius: var(--radius-xs);
    background: none;
    color: var(--muted);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-caption);
  }
  .extra-content {
    display: flow-root;
  }
  .extra .hint {
    margin: var(--space-6) 0;
  }
  .extra-params {
    width: 100%;
    max-width: 100%;
    font-family: monospace;
    resize: vertical;
  }
</style>
