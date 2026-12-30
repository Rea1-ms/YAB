<script lang="ts">
  import { api } from '../../shared/api/api';
  import { t, tNow } from '../../shared/i18n';
  import { toast } from '../../shared/utils/toast';
  import type { LogEntry } from '../../shared/api/types';
  import Icon from '../../shared/ui/Icon.svelte';

  let { entries }: { entries: LogEntry[] } = $props();
  let logEl = $state<HTMLDivElement>();
  let logHeight = $state(0);
  let followEnabled = $state(true);
  let nearBottom = $state(true);
  let cleared = $state.raw(new Set<string | LogEntry>());
  let query = $state('');
  let level = $state(0);
  let system = $state<LogEntry[] | null>(null);
  let loading = $state(false);
  let systemClear = $state.raw(new Set<string>());
  const systemId = (row: LogEntry) => row.id ?? JSON.stringify([row.t, row.l, row.m]);
  const levels = ['全部等级', '普通信息', '警告', '错误', '严重错误'];
  const keyword = $derived(query.trim().toLowerCase());
  const visible = $derived(
    (system ?? entries)
      .filter(
        (row) =>
          !(system ? systemClear.has(systemId(row)) : cleared.has(row.id ?? row)) &&
          (!level || level === row.l),
      )
      .map((row) => ({
        ...row,
        m: row.m.replace(
          /(?:password|passwd|pwd|passphrase|secret|token|cookie|authorization|bearer|basic\s+|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|webhook|sctkey|credential|sessionid|push_\w+|proxy|chat_id|密码|令牌|密钥|凭据|口令|(?:\b(?:key|auth|config|headers|params)\b|配置)["']?\s*[:=]|(?:https?|socks5?|wss?|ftp):\/\/|eyJ[\w-]+\.[\w-]+\.|(?:gh[pousr]_|sk-)[\w-]{8})[\s\S]*/i,
          '[***]',
        ),
      }))
      .filter(({ m }) => m.toLowerCase().includes(keyword)),
  );
  const content = $derived(visible.map(({ t, m }) => `${formatTime(t)}  ${m}`).join('\n'));

  async function showSystem() {
    loading = true;
    try {
      system = await api.diagnostics();
      nearBottom = true;
    } catch {
      system = null;
      toast('error', tNow()('无法读取系统日志'));
    } finally {
      loading = false;
    }
  }

  function exportLog() {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    anchor.download = system ? 'yab-system.txt' : 'yab-run.txt';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }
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
    if (system) systemClear = new Set(system.map(systemId));
    else cleared = new Set(entries.map((row) => row.id ?? row));
    nearBottom = true;
  }

  async function copyLog(): Promise<void> {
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
    <h2>
      {$t(system ? '系统日志' : '运行日志')} <span class="dim">{visible.length} {$t('条')}</span>
    </h2>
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
  <div class="filters">
    <input
      class="input log-search"
      type="search"
      aria-label={$t('搜索日志')}
      placeholder={$t('搜索日志')}
      bind:value={query}
    />
    <select class="input log-level" aria-label={$t('全部等级')} bind:value={level}>
      {#each levels as label, i (i)}<option value={i}>{$t(label)}</option>{/each}
    </select>
    <button
      type="button"
      class="mini system-log"
      disabled={loading}
      onclick={() => {
        if (system) system = null;
        else void showSystem();
      }}
    >
      {$t(system ? '运行日志' : '系统日志')}
    </button>
    {#if system}<button class="mini" type="button" disabled={loading} onclick={showSystem}>
        {$t('刷新')}
      </button>{/if}
    <button class="mini export-log" type="button" disabled={!visible.length} onclick={exportLog}>
      {$t('导出文本')}
    </button>
  </div>
  <div class="log-body" bind:this={logEl} bind:clientHeight={logHeight} onscroll={onScroll}>
    {#if !visible.length}
      <p class="log-empty dim">
        {#if keyword || level}
          {$t('没有匹配的日志')}
          <button
            class="mini"
            type="button"
            onclick={() => {
              query = '';
              level = 0;
            }}
          >
            {$t('清除筛选')}
          </button>
        {:else}
          {$t('暂无日志')}
        {/if}
      </p>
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
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-6);
    padding: var(--space-6) var(--space-12);
  }
  .filters input {
    min-width: 0;
    flex: 1 1 100px;
  }
  .log-card {
    flex: 1;
    min-block-size: 260px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-8);
    padding: var(--space-7) var(--space-12) var(--space-7) var(--space-16);
    border-bottom: 1px solid var(--border);
  }
  .log-head h2 {
    margin: 0;
    font-size: var(--font-size-control);
    font-weight: var(--weight-semibold);
  }
  .log-head h2 span {
    margin-inline-start: var(--space-5);
    font-weight: var(--weight-regular);
    white-space: nowrap;
  }
  .log-actions {
    display: flex;
    gap: var(--space-4);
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
    padding: var(--space-8) var(--space-10) var(--space-10);
    font-family: var(--mono);
    font-size: var(--font-size-detail);
    line-height: 1.65;
  }
  .log-line {
    display: flex;
    gap: var(--space-12);
    padding: 1px var(--space-6);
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
    margin: var(--space-4) var(--space-6);
    font-family: inherit;
  }
</style>
