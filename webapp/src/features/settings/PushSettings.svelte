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
  import PushChannelParams from './PushChannelParams.svelte';
  import AccordionCard from '../../shared/ui/AccordionCard.svelte';
  import SaveStatus from '../../shared/ui/SaveStatus.svelte';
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
  {#each
    [
      ['push_after_error', '出错时推送'],
      ['push_after_completion', '完成后推送'],
    ] as [key, label] (key)
  }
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
    {const channelId = $derived(id + '-channel-' + index)}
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
      <PushChannelParams
        {channel}
        {index}
        {busy}
        {flush}
        provider={providers.find((item) => item.id === channel.provider)}
        expanded={!!expandedParams[index]}
        ontoggle={() => (expandedParams[index] = !expandedParams[index])}
        extra={extraDrafts[index] ?? '{}'}
        onparam={(key, value) => {
          editChannels().channels[index].params[key] = value;
          requestSave(true);
        }}
        onproxy={(value) => {
          editChannels().channels[index].proxy = value;
          requestSave(true);
        }}
        onextra={(value) => {
          editChannels().extraParams[index] = value;
          requestSave(true);
        }}
      />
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
  .validation-error {
    margin-bottom: var(--space-8);
  }
  .empty {
    padding: var(--space-12) 0;
  }
</style>
