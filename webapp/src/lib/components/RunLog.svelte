<script lang="ts">
  import { t, tNow } from '../i18n';
  import { toast } from '../toast';
  import type { LogEntry } from '../types';
  import Icon from './Icon.svelte';

  let { entries }: { entries: LogEntry[] } = $props();
  let logEl = $state<HTMLDivElement>();
  let logHeight = $state(0);
  let followEnabled = $state(true);
  let nearBottom = $state(true);
  let clearedThrough = $state(-Infinity);
  const visible = $derived(entries.filter(({ t }) => t > clearedThrough));
  const following = $derived(followEnabled && nearBottom);

  const timeFormatter = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  function formatTime(seconds: number): string {
    return timeFormatter.format(seconds * 1000);
  }

  function logTone({ l, m }: LogEntry): string {
    if (l >= 3) return 'error';
    if (l === 2) return 'warning';
    return /:\s*\[[^\]\r\n]+\] start$/m.test(m) ? 'start' : '';
  }

  function onScroll(event: Event & { currentTarget: HTMLDivElement }): void {
    const node = event.currentTarget;
    nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
  }

  function toggleFollow(): void {
    followEnabled = !following;
    if (followEnabled) nearBottom = true;
  }

  $effect(() => {
    if (visible.length && logHeight && following && logEl) logEl.scrollTop = logEl.scrollHeight;
  });

  function clearLog(): void {
    clearedThrough = visible.at(-1)?.t ?? clearedThrough;
    nearBottom = true;
  }

  async function copyLog(): Promise<void> {
    const content = visible.map(({ t, m }) => `${formatTime(t)}  ${m}`).join('\n');
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      // 局域网的普通 HTTP 页面可能没有剪贴板接口。
      const selection = window.getSelection();
      if (!logEl || !selection) {
        toast('info', tNow()('无法复制日志'));
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(logEl);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('copy')) {
        toast('info', tNow()('请手动复制已选中的日志'));
        return;
      }
      selection.removeAllRanges();
    }
    toast('success', tNow()('已复制日志'));
  }
</script>

<section class="card log-card" aria-label={$t('运行日志')}>
  <header class="log-head">
    <h2>{$t('运行日志')} <span class="dim">{visible.length} {$t('条')}</span></h2>
    <div class="log-actions">
      <button
        class="mini"
        type="button"
        title={$t('清空当前日志显示')}
        aria-label={$t('清空当前日志显示')}
        onclick={clearLog}
        disabled={!visible.length}
      >
        <Icon name="trash" />
      </button>
      <button
        class="mini"
        type="button"
        title={$t('复制日志')}
        aria-label={$t('复制日志')}
        onclick={copyLog}
        disabled={!visible.length}
      >
        <Icon name="copy" />
      </button>
      <button
        class="mini"
        class:following
        type="button"
        title={$t('跟随最新日志')}
        aria-label={$t('跟随最新日志')}
        aria-pressed={following}
        onclick={toggleFollow}
      >
        <Icon name="follow" />
      </button>
    </div>
  </header>
  <div class="log-body" bind:this={logEl} bind:clientHeight={logHeight} onscroll={onScroll}>
    {#if !visible.length}
      <p class="log-empty dim">{$t('暂无日志')}</p>
    {/if}
    {#each visible as entry, i (i)}
      <div class="log-line {logTone(entry)}">
        <span class="log-time">{formatTime(entry.t)}</span>
        <span class="log-message">{entry.m}</span>
      </div>
    {/each}
  </div>
</section>

<style>
  .log-card {
    flex: 1;
    min-block-size: 210px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 12px 7px 16px;
    border-bottom: 1px solid var(--border);
  }
  .log-head h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .log-head h2 span {
    margin-inline-start: 5px;
    font-weight: 400;
    white-space: nowrap;
  }
  .log-actions {
    display: flex;
    gap: 4px;
  }
  .log-actions button {
    display: grid;
    place-items: center;
    inline-size: 30px;
    block-size: 28px;
    padding: 0;
    background: transparent;
    border-color: transparent;
  }
  .log-actions button:hover:not(:disabled) {
    background: var(--panel2);
  }
  .log-actions button.following {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .log-body {
    flex: 1;
    min-block-size: 0;
    overflow-y: auto;
    padding: 8px 10px 10px;
    font-family: var(--mono);
    font-size: 12.5px;
    line-height: 1.65;
  }
  .log-line {
    display: flex;
    gap: 12px;
    padding: 1px 6px;
    border-inline-start: 2px solid transparent;
    color: var(--l1);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .log-line.start {
    color: var(--ok);
    background: color-mix(in srgb, var(--ok) 5%, transparent);
    border-inline-start-color: color-mix(in srgb, var(--ok) 55%, transparent);
  }
  .log-line.warning {
    color: var(--l2);
  }
  .log-line.error {
    color: var(--l3);
    background: color-mix(in srgb, var(--l3) 7%, transparent);
    border-inline-start-color: color-mix(in srgb, var(--l3) 62%, transparent);
  }
  .log-time {
    flex: none;
    color: var(--muted);
  }
  .log-message {
    min-width: 0;
  }
  .log-empty {
    margin: 4px 6px;
    font-family: inherit;
  }
</style>
