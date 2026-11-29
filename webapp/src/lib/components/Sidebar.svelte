<script lang="ts">
  import { LOCALES, locale, t } from '../i18n';
  import { GLOBAL_PAGES, PAGES, type GlobalPageId, type PageId } from '../router';
  import { connected, meta } from '../stores';
  import type { ConfigEntry } from '../types';
  import Icon from './Icon.svelte';
  import PopupMenu from './PopupMenu.svelte';
  import ProfileControls from './ProfileControls.svelte';

  let {
    scan,
    dir,
    page,
    globalPage,
    currentName,
    configError,
  }: {
    scan: ConfigEntry[];
    dir: string;
    page: PageId;
    globalPage: GlobalPageId | null;
    currentName: string;
    configError?: string;
  } = $props();

  const languages = LOCALES.map(({ code, label }) => ({ value: code, label }));
  type StatusTone = 'ok' | 'warning' | 'error' | 'unknown';
  const ocrTone = $derived<StatusTone>(
    !$connected ? 'unknown' : $meta?.ocr_error ? 'error' : $meta?.ocr_ready ? 'ok' : 'warning',
  );
  const ocrLabels: Record<StatusTone, string> = {
    ok: 'OCR 就绪',
    warning: 'OCR 初始化中…',
    error: 'OCR 初始化失败',
    unknown: '后端未连接，OCR 状态未知',
  };
</script>

<aside class="sidebar">
  <div class="brand">
    <img class="logo" src="/favicon.ico" alt="" width="38" height="38" />
    <div class="brand-copy">
      <div class="brand-name">YAB</div>
      <div class="brand-ver">{$meta?.version ?? '…'}</div>
    </div>
    <div class="side-status" role="status">
      {@render status(
        $connected ? 'ok' : 'error',
        $t($connected ? '后端已连接' : '后端断开，重连中…'),
      )}
      {@render status(
        ocrTone,
        $t(ocrLabels[ocrTone]),
        ocrTone === 'error' ? $meta?.ocr_error : undefined,
      )}
    </div>
  </div>

  <ProfileControls {scan} {dir} {page} {globalPage} {currentName} {configError} />

  <nav class="nav" aria-label={$t('主导航')}>
    {#each PAGES as p (p.id)}
      <a
        href={`#/${encodeURIComponent(dir)}/${p.id}`}
        class:active={page === p.id && !globalPage}
        aria-current={page === p.id && !globalPage ? 'page' : undefined}
        aria-label={$t(p.label)}
        title={$t(p.label)}
      >
        <Icon name={p.id} />
        <span>{$t(p.label)}</span>
      </a>
    {/each}
  </nav>

  <div class="side-footer">
    <nav class="nav global-nav" aria-label={$t('更新与帮助')}>
      {#each GLOBAL_PAGES as g (g.id)}
        <a
          href={`#/${g.id}`}
          class:active={globalPage === g.id}
          aria-current={globalPage === g.id ? 'page' : undefined}
          aria-label={$t(g.label)}
          title={$t(g.label)}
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

{#snippet status(tone: StatusTone, label: string, detail?: string | null)}
  <span class="side-indicator" data-tone={tone} title={detail ? `${label}\n${detail}` : label}>
    <span class="status-dot" aria-hidden="true"></span>
    <span class="status-label" class:visually-hidden={tone === 'ok' || tone === 'unknown'}>
      {label}
    </span>
  </span>
{/snippet}

<style>
  .sidebar {
    --nav-inline-padding: 12px;
    width: 232px;
    flex: none;
    background: var(--panel);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    padding: 14px 12px 12px;
    gap: 14px;
    overflow: auto;
  }
  .brand {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .logo {
    width: 38px;
    height: 38px;
    border-radius: 9px;
    display: block;
    object-fit: contain;
    flex: none;
  }
  .brand-name {
    font-weight: 700;
    font-size: 16px;
    letter-spacing: 1px;
  }
  .brand-copy {
    min-width: 0;
  }
  .brand-ver {
    font-size: 11px;
    color: var(--muted);
    font-family: var(--mono);
    overflow-wrap: anywhere;
  }
  .nav {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .nav a {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--muted);
    text-decoration: none;
    padding: 8px var(--nav-inline-padding);
    border-radius: 7px;
    font-size: 14px;
    border: 1px solid transparent;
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
    background: rgba(122, 162, 247, 0.1);
    border-color: rgba(122, 162, 247, 0.35);
  }
  .side-footer {
    margin-top: auto;
    border-top: 1px solid var(--border);
    padding-top: 8px;
  }
  .global-nav {
    flex-direction: row;
    gap: 4px;
  }
  .global-nav a {
    flex: 1;
    min-width: 0;
    padding-inline-end: 4px;
  }
  .global-nav a span {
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
    border-radius: 7px;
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
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 4px 10px;
    margin-inline-start: auto;
    min-width: 0;
    font-size: 12px;
    line-height: 1.4;
  }
  .side-indicator {
    display: flex;
    position: relative;
    align-items: flex-start;
    min-width: 0;
    gap: 6px;
    color: var(--faint);
  }
  .side-indicator[data-tone='ok'] {
    color: color-mix(in srgb, var(--ok) 65%, var(--panel));
  }
  .side-indicator[data-tone='warning'] {
    color: var(--l2);
  }
  .side-indicator[data-tone='error'] {
    color: var(--danger);
  }
  .status-dot {
    width: 7px;
    height: 7px;
    flex: none;
    margin-block: 5px;
    background: currentColor;
    border-radius: 50%;
  }
  .status-label {
    overflow-wrap: anywhere;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  @media (max-width: 860px) {
    .sidebar {
      width: 178px;
    }
  }
  @media (max-width: 620px) {
    .sidebar {
      --nav-inline-padding: 9px;
      width: 100%;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px 12px;
      overflow: visible;
      padding: 10px 12px 12px;
      border-right: 0;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      gap: 8px;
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
      gap: 3px;
    }
    .nav a {
      padding: 7px var(--nav-inline-padding);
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
    .side-status {
      justify-content: flex-start;
    }
  }
</style>
