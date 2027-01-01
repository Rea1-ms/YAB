<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity';
  import { onMount } from 'svelte';
  import { updates } from '../features/profile/notices.svelte';
  import { settingsAttention } from '../features/settings/settings-notices.svelte';
  import { hasPluginIssues } from '../features/plugins/plugin-notices.svelte';
  import { hasUnreadHelp } from '../features/update/help-notices.svelte';
  import { fullText } from '../shared/utils/full-text';
  import { LOCALES, locale, t } from '../shared/i18n';
  import { GLOBAL_PAGES, PAGES, type GlobalPageId, type PageId } from './router';
  import { connected, meta } from '../shared/api/connection';

  import type { ConfigEntry } from '../shared/api/types';
  import Icon from '../shared/ui/Icon.svelte';
  import PopupMenu from '../shared/ui/PopupMenu.svelte';
  import ProfileControls from '../features/profile/ProfileControls.svelte';
  import StatusIndicator from './StatusIndicator.svelte';

  let {
    scan,
    dir,
    page,
    globalPage,
    currentName,
    configError,
    pages,
    newTasks,
  }: {
    scan: ConfigEntry[];
    dir: string;
    page: PageId;
    globalPage: GlobalPageId | null;
    currentName: string;
    configError?: string;
    pages: Record<string, { unread: boolean; attention: boolean }>;
    newTasks: boolean;
  } = $props();

  onMount(() => updates.listen());
  const iconsOnly = new MediaQuery('(max-width: 620px)');
  const languages = LOCALES.map(({ code, label }) => ({ value: code, label }));
  type StatusTone = 'ok' | 'warning' | 'error' | 'unknown';
  const ocrTone = $derived<StatusTone>(
    !$connected ? 'unknown' : $meta?.ocr_error ? 'error' : $meta?.ocr_ready ? 'ok' : 'warning',
  );
  const ocrLabels: Record<StatusTone, string> = {
    ok: 'OCR已就绪',
    warning: 'OCR初始化中…',
    error: 'OCR初始化失败',
    unknown: '后端未连接，OCR状态未知',
  };
  const ocrShortLabel = $derived(
    ocrTone === 'warning' ? $t('初始化中') : ocrTone === 'error' ? $t('识别失败') : undefined,
  );
</script>

<aside class="sidebar">
  <div class="brand">
    <img class="logo" src="/favicon.ico" alt="" width="38" height="38" />
    <div class="brand-copy">
      <div class="brand-name">YAB</div>
      <div class="brand-ver">{$meta?.version ?? '…'}</div>
    </div>
    <div class="side-status" role="status">
      <StatusIndicator
        tone={$connected ? 'ok' : 'error'}
        label={$t($connected ? '后端服务已连接' : '后端服务断开，重连中…')}
        shortLabel={$connected ? undefined : $t('重连中')}
      />
      <StatusIndicator
        tone={ocrTone}
        label={$t(ocrLabels[ocrTone])}
        shortLabel={ocrShortLabel}
        detail={ocrTone === 'error' ? $meta?.ocr_error : undefined}
      />
    </div>
  </div>

  <ProfileControls {scan} {dir} {page} {globalPage} {currentName} {configError} />

  <nav class="nav" aria-label={$t('主导航')}>
    {#each PAGES as p (p.id)}
      {@const unread = pages[p.id]?.unread || (p.id === 'schedule' && newTasks)}
      {@const attention =
        pages[p.id]?.attention ||
        (p.id === 'settings' && settingsAttention(dir)) ||
        (p.id === 'plugins' && hasPluginIssues(dir))}
      <a
        href={`#/${encodeURIComponent(dir)}/${p.id}`}
        class:active={page === p.id && !globalPage}
        aria-current={page === p.id && !globalPage ? 'page' : undefined}
        aria-label={$t(p.label)}
        class:unread
        class:attention={!unread && attention}
        aria-describedby={unread ? 'new-notice' : attention ? 'attention-notice' : undefined}
        {@attach iconsOnly.current ? fullText($t(p.label)) : undefined}
      >
        <Icon name={p.id} />
        <span>{$t(p.label)}</span>
      </a>
    {/each}
  </nav>

  <div class="side-footer">
    <nav class="nav global-nav" aria-label={$t('更新与帮助')}>
      {#each GLOBAL_PAGES as g (g.id)}
        {@const unread = updates.unread || hasUnreadHelp($locale)}
        <a
          href={`#/${g.id}`}
          class:active={globalPage === g.id}
          aria-current={globalPage === g.id ? 'page' : undefined}
          aria-label={$t(g.label)}
          class:unread
          class:attention={!unread && updates.downloaded}
          aria-describedby={
            updates.unread
              ? 'release-notice'
              : unread
                ? 'new-notice'
                : updates.downloaded
                  ? 'attention-notice'
                  : undefined
          }
          {@attach iconsOnly.current ? fullText($t(g.label)) : undefined}
        >
          <Icon name={g.id} />
          <span>{$t(g.label)}</span>
        </a>
      {/each}
      <PopupMenu
        label={$t('界面语言')}
        triggerClass="language-control"
        panelClass="language-menu"
        placement="above"
        items={languages}
        selected={$locale}
        onselect={locale.set}
      >
        {#snippet trigger()}<Icon name="globe" />{/snippet}
      </PopupMenu>
    </nav>
  </div>
</aside>

<style>
  .sidebar {
    --nav-inline-padding: 12px;
    width: 232px;
    flex: none;
    background: var(--panel);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    padding: var(--space-14) var(--space-12) var(--space-12);
    gap: var(--space-14);
    overflow: auto;
  }
  .brand {
    display: flex;
    gap: var(--space-10);
    align-items: center;
  }
  .logo {
    width: 38px;
    height: 38px;
    border-radius: var(--radius-lg);
    display: block;
    object-fit: contain;
    flex: none;
  }
  .brand-name {
    font-weight: var(--weight-bold);
    font-size: var(--font-size-title);
    letter-spacing: 1px;
  }
  .brand-copy {
    flex: none;
  }
  .brand-ver {
    font-size: var(--font-size-tiny);
    color: var(--muted);
    font-family: var(--mono);
    white-space: nowrap;
  }
  .nav {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .nav a {
    display: flex;
    align-items: center;
    gap: var(--space-10);
    color: var(--muted);
    text-decoration: none;
    padding: var(--space-8) var(--nav-inline-padding);
    border-radius: var(--radius-md);
    font-size: var(--font-size-body);
    border: 1px solid transparent;
  }
  .nav a:is(.unread, .attention) {
    position: relative;
  }
  .nav a:is(.unread, .attention)::after {
    position: absolute;
    inset-inline-end: 9px;
    inset-block-start: calc(50% - 4px);
  }
  @media (min-width: 621px) {
    .nav a:is(.unread, .attention) {
      padding-inline-end: 22px;
    }
  }
  .nav a :global(svg) {
    flex: none;
  }
  .nav a:hover {
    color: var(--text);
    background: var(--panel2);
  }
  .nav a.active {
    color: var(--accent);
    background: var(--accent-soft);
    border-color: var(--accent-border);
  }
  .side-footer {
    margin-top: auto;
    border-top: 1px solid var(--border);
    padding-top: var(--space-8);
  }
  .global-nav {
    flex-direction: row;
    gap: var(--space-4);
  }
  .global-nav a {
    flex: 1;
    min-width: 0;
    padding-inline-end: var(--space-4);
  }
  .nav a span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .global-nav :global(.language-control) {
    width: 34px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .global-nav :global(.language-control:is(:hover, [aria-expanded='true'])) {
    background: var(--panel2);
    color: var(--text);
  }
  .global-nav :global(.language-control:focus-visible) {
    outline-offset: -2px;
  }
  .side-status {
    display: grid;
    gap: var(--space-2);
    margin-inline-start: auto;
    font-size: var(--font-size-caption);
    line-height: 1.4;
  }
  @media (max-width: 860px) {
    .sidebar {
      width: 178px;
    }
    .brand {
      gap: var(--space-8);
    }
    .side-status {
      font-size: var(--font-size-tiny);
    }
  }
  @media (max-width: 620px) {
    .sidebar {
      --nav-inline-padding: clamp(4px, 2.1vw, 9px);
      width: 100%;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: var(--space-8) var(--space-12);
      overflow: visible;
      padding: var(--space-10) var(--space-12) var(--space-12);
      border-right: 0;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      max-inline-size: 40vw;
    }
    .logo {
      width: 30px;
      height: 30px;
    }
    .brand-copy {
      display: none;
    }
    .nav {
      grid-column: 1 / 3;
      flex-direction: row;
      gap: var(--space-3);
    }
    .nav a {
      padding: var(--space-7) var(--nav-inline-padding);
    }
    .nav a:is(.unread, .attention)::after {
      inset-inline-end: 2px;
      inset-block-start: 1px;
    }
    .nav a span {
      display: none;
    }
    .side-footer {
      display: contents;
    }
    .global-nav {
      grid-column: 3;
    }
  }
</style>
