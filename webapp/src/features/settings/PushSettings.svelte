<script module lang="ts">
  import type { DirectoryEntry } from '../../shared/ui/SectionDirectory.svelte';

  const triggers = { id: 'settings-push-triggers', label: '通知触发条件' };
  const channelsGroup = { id: 'settings-push-channels', label: '推送渠道' };
  export const pushSettingsEntry = {
    id: 'settings-push',
    label: '推送通知',
    defaultOpen: true,
    groups: [triggers, channelsGroup],
  } satisfies DirectoryEntry;
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { api } from '../../shared/api/api';
  import { meta } from '../../shared/api/connection';
  import { setConfigValue } from '../profile/stores';
  import { t, tNow } from '../../shared/i18n';
  import { toast } from '../../shared/utils/toast';
  import { collapse } from '../../shared/utils/motion';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';
  import SaveStatus from '../../shared/ui/SaveStatus.svelte';
  import Icon from '../../shared/ui/Icon.svelte';
  import Switch from '../../shared/ui/Switch.svelte';
  import type { ConfigArgs, PushChannel } from '../../shared/api/types';
  import type { PushDraft, PushEditor } from './settings-drafts.svelte';

  let {
    dir,
    args,
    editor,
    open = $bindable(pushSettingsEntry.defaultOpen),
  }: {
    dir: string;
    args: ConfigArgs;
    editor: PushEditor;
    open?: boolean;
  } = $props();
  const draft = $derived(editor.draft);
  const providers = $derived($meta?.push_providers ?? []);
  const savedChannels = $derived(
    Array.isArray(args.push_onepush) && providers.length
      ? (args.push_onepush as PushChannel[])
      : [],
  );
  const channels = $derived(draft?.channels ?? savedChannels);
  const extraDrafts = $derived(draft?.extraParams ?? savedChannels.map(extraParams));
  let expandedParams = $state<boolean[]>([]);
  const id = $props.id();
  const completionHelpId = `${id}-completion-help`;
  let testing = $state<number | null>(null);
  const busy = $derived(testing !== null);

  function flush(): void {
    void editor.autoSave.flush();
  }

  function requestSave(debounce = false): void {
    const revision = ++editor.revision;
    const save = () => saveChannels(revision);
    if (debounce) editor.autoSave.schedule(save);
    else void editor.autoSave.commit(save);
  }

  async function saveChannels(revision: number): Promise<boolean> {
    const current = editor.draft;
    if (!current) return true;
    let values: PushChannel[];
    try {
      values = current.channels.map((channel, index) =>
        buildChannel(channel, current.extraParams[index]),
      );
    } catch (error) {
      editor.validationError = error instanceof Error ? error.message : String(error);
      return false;
    }
    editor.validationError = undefined;
    const saved = await setConfigValue(dir, 'push_onepush', values);
    if (saved && editor.revision === revision) editor.draft = undefined;
    return saved;
  }

  onDestroy(flush);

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

  function requiredKeys(provider: string): string[] {
    return providers.find((item) => item.id === provider)?.required ?? [];
  }

  function extraParams(channel: PushChannel): string {
    const required = requiredKeys(channel.provider);
    const extra = Object.fromEntries(
      Object.entries(channel.params).filter(([key]) => !required.includes(key)),
    );
    return JSON.stringify(extra, null, 2);
  }

  function editChannels(): PushDraft {
    editor.draft ??= { channels: structuredClone(savedChannels), extraParams: [...extraDrafts] };
    return editor.draft;
  }

  function addChannel(): void {
    const current = editChannels();
    current.channels.push({ provider: 'telegram', enabled: true, params: {}, proxy: '' });
    current.extraParams.push('{}');
    requestSave();
  }

  function removeChannel(index: number): void {
    const current = editChannels();
    current.channels.splice(index, 1);
    current.extraParams.splice(index, 1);
    expandedParams.splice(index, 1);
    requestSave();
  }

  function changeProvider(index: number, provider: string): void {
    const current = editChannels();
    const channel = current.channels[index];
    current.channels[index] = {
      ...channel,
      provider,
      params: {},
      proxy: provider === 'system' ? '' : channel.proxy,
    };
    current.extraParams[index] = '{}';
    requestSave();
  }

  function buildChannel(channel: PushChannel, rawParams: string): PushChannel {
    if (channel.provider === 'system') return { ...channel, params: {}, proxy: '' };
    let extra: unknown;
    try {
      extra = JSON.parse(rawParams || '{}');
    } catch {
      throw new Error(tNow()('更多参数需要填写有效的 JSON 对象'));
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
      throw new Error(tNow()('更多参数需要填写有效的 JSON 对象'));
    }
    const required = Object.fromEntries(
      requiredKeys(channel.provider).map((key) => [key, channel.params[key] ?? '']),
    );
    return { ...channel, params: { ...extra, ...required } };
  }

  async function testChannel(index: number): Promise<void> {
    testing = index;
    try {
      const channel = { ...buildChannel(channels[index], extraDrafts[index]), enabled: true };
      const result = await api.config.testPush(dir, channel);
      if (result) toast(result.success ? 'success' : 'error', tNow()(result.message));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : String(error));
    } finally {
      testing = null;
    }
  }
</script>

<AccordionCard
  title={pushSettingsEntry.label}
  tip="支持本机系统通知和多个远程渠道。旧推送配置会自动沿用。"
  className="push-settings"
  anchorId={pushSettingsEntry.id}
  bind:open
>
  <h3 class="group-heading" id={triggers.id} tabindex="-1">
    {$t(triggers.label)}
  </h3>
  {#each [['push_after_error', '出错时推送'], ['push_after_completion', '完成后推送']] as [key, label] (key)}
    <div class="form-field switch-field">
      <label class="form-field-label" for={key}>{$t(label)}</label>
      <Switch
        id={key}
        checked={Boolean(args[key])}
        {label}
        descriptionId={key === 'push_after_completion' ? completionHelpId : undefined}
        onchange={(value) => void setConfigValue(dir, key, value)}
      />
    </div>
  {/each}
  <p class="dim completion-hint" id={completionHelpId}>
    {$t(
      '完成后推送包括一轮日常任务完成，以及剧情推进、活动一键执行中的单次任务完成；手动停止不会发送完成通知。',
    )}
  </p>

  <h3 class="group-heading channel-heading" id={channelsGroup.id} tabindex="-1">
    {$t(channelsGroup.label)}
  </h3>
  {#each channels as channel, index (index)}
    {@const channelId = id + '-channel-' + index}
    <div
      class="push-channel"
      data-config-key="push_onepush"
      role="group"
      aria-labelledby={channelId}
    >
      <div class="channel-head">
        <strong id={channelId}>
          <label class="switch-label" for={channelId + '-enabled'}>
            {$t(channelsGroup.label)}
            {index + 1}
          </label>
        </strong>
        <Switch
          id={channelId + '-enabled'}
          checked={channel.enabled}
          disabled={busy}
          label="启用渠道"
          descriptionId={channelId}
          onchange={(value) => {
            editChannels().channels[index].enabled = value;
            requestSave();
          }}
        />
        <button
          class="btn small"
          type="button"
          disabled={busy}
          aria-describedby={channelId}
          onclick={() => removeChannel(index)}
        >
          {$t('移除渠道')}
        </button>
      </div>
      <div class="form-field">
        <label class="form-field-label" for={`push-provider-${index}`}>{$t('渠道类型')}</label>
        <div class="form-field-control">
          <select
            id={`push-provider-${index}`}
            class="input"
            value={channel.provider}
            disabled={busy}
            onchange={(event) => changeProvider(index, event.currentTarget.value)}
          >
            {#each providers as provider (provider.id)}
              <option value={provider.id}>{$t(provider.label)}</option>
            {/each}
          </select>
          {#if channel.provider === 'system'}
            <p class="hint">
              {$t(
                '使用 Windows（视窗系统）通知，无需填写参数；通知显示在运行脚本的电脑上，关闭网页后仍可接收。',
              )}
            </p>
          {/if}
        </div>
      </div>
      {#if channel.provider !== 'system'}
        {#each requiredKeys(channel.provider) as key (key)}
          <div class="form-field">
            <label class="form-field-label" for={`push-${index}-${key}`}>
              {$t(labels[key] ?? key)}
            </label>
            <div class="form-field-control">
              <input
                id={`push-${index}-${key}`}
                class="input"
                type={/token|key|password|secret|webhook/.test(key) ? 'password' : 'text'}
                autocomplete="off"
                disabled={busy}
                value={String(channel.params[key] ?? '')}
                onchange={flush}
                oninput={(event) => {
                  editChannels().channels[index].params[key] = event.currentTarget.value;
                  requestSave(true);
                }}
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
                type="text"
                value={channel.proxy ?? ''}
                disabled={busy}
                placeholder="http://127.0.0.1:7890"
                onchange={flush}
                oninput={(event) => {
                  editChannels().channels[index].proxy = event.currentTarget.value;
                  requestSave(true);
                }}
              />
              <span class="hint">{$t('留空使用系统网络设置。')}</span>
            </div>
          </div>
        {/if}
        <div class="extra">
          <button
            class="extra-toggle"
            type="button"
            aria-expanded={!!expandedParams[index]}
            aria-controls={expandedParams[index] ? id + '-' + index : undefined}
            onclick={() => (expandedParams[index] = !expandedParams[index])}
          >
            <span class="chevron" class:open={expandedParams[index]}>
              <Icon name="chevron" size={14} />
            </span>
            {$t('更多参数')}
          </button>
          {#if expandedParams[index]}
            <div class="extra-content" id={id + '-' + index} transition:collapse>
              <p class="hint">{$t('以 JSON 对象填写可选参数，标题和正文由任务自动提供。')}</p>
              <p class="hint mono">
                {providers
                  .find((provider) => provider.id === channel.provider)
                  ?.optional.join(', ')}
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
                value={extraDrafts[index] ?? '{}'}
                onchange={flush}
                oninput={(event) => {
                  editChannels().extraParams[index] = event.currentTarget.value;
                  requestSave(true);
                }}></textarea>
            </div>
          {/if}
        </div>
      {/if}
      <button
        class="btn small"
        type="button"
        aria-describedby={channelId}
        disabled={busy}
        onclick={() => testChannel(index)}
      >
        {testing === index ? $t('发送中…') : $t('发送测试通知')}
      </button>
    </div>
  {/each}
  {#if channels.length === 0}<p class="hint empty">{$t('尚未配置推送渠道')}</p>{/if}
  {#if editor.validationError}
    <p class="hint validation-error" role="status">{editor.validationError}</p>
  {:else}
    <SaveStatus queue={editor.autoSave} />
  {/if}
  <div class="push-actions">
    <button
      class="btn"
      type="button"
      disabled={busy || channels.length >= 32 || !providers.length}
      onclick={addChannel}
    >
      {$t('添加渠道')}
    </button>
  </div>
</AccordionCard>

<style>
  .group-heading {
    font-size: var(--font-size-body);
    margin: var(--space-6) 0 var(--space-4);
  }
  .completion-hint {
    margin: 0;
    line-height: var(--line-body);
    overflow-wrap: anywhere;
  }
  .channel-heading {
    margin-top: var(--space-16);
  }
  .push-channel {
    border-top: 1px solid var(--border);
    padding: var(--space-12) 0;
    min-width: 0;
  }
  .channel-head,
  .push-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-10);
  }
  .channel-head {
    margin-bottom: var(--space-8);
  }
  .channel-head strong {
    margin-right: auto;
    font-size: var(--font-size-control);
  }
  .small {
    padding: var(--space-5) var(--space-9);
    font-size: var(--font-size-caption);
  }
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
  .validation-error {
    margin-bottom: var(--space-8);
  }
  .empty {
    padding: var(--space-12) 0;
  }
</style>
