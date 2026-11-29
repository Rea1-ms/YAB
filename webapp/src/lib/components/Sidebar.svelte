<script lang="ts">
  import { LOCALES, locale, t, type LocaleCode } from '../i18n';
  import { GLOBAL_PAGES, PAGES, type GlobalPageId, type PageId } from '../router';
  import { connected, meta } from '../stores';
  import type { ConfigEntry } from '../types';
  import Icon from './Icon.svelte';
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

  function onLangChange(event: Event): void {
    locale.set((event.currentTarget as HTMLSelectElement).value as LocaleCode);
  }
</script>

<aside class="sidebar">
  <div class="brand">
    <img class="logo" src="/favicon.ico" alt="" width="38" height="38" />
    <div>
      <div class="brand-name">YAB</div>
      <div class="brand-ver">{$meta?.version ?? '…'}</div>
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
  </nav>

  <div class="side-status">
    <div class="st" title={$t($connected ? '后端已连接' : '连接断开，自动重连中')}>
      <span class="dot" class:ok={$connected}></span>{$t('连接')}
    </div>
    <div class="st" title={$meta?.ocr_error || $t($meta?.ocr_ready ? 'OCR 就绪' : 'OCR 初始化中…')}>
      <span class="dot" class:ok={$meta?.ocr_ready === true}></span>OCR
    </div>
    <select
      class="input lang-select"
      value={$locale}
      title={$t('界面语言')}
      onchange={onLangChange}
    >
      {#each LOCALES as l (l.code)}
        <option value={l.code}>{l.label}</option>
      {/each}
    </select>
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
    padding: 14px 12px 32px;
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
  .brand-ver {
    font-size: 11px;
    color: var(--muted);
    font-family: var(--mono);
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
  .global-nav {
    margin-top: auto;
    border-top: 1px solid var(--border);
    padding-top: 8px;
  }
  .side-status {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .st {
    display: flex;
    padding-inline-start: calc(var(--nav-inline-padding) + 1px);
    align-items: center;
    gap: 8px;
  }
  .lang-select {
    width: 100%;
    font-size: 12px;
    padding: 4px 6px;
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
      padding: 10px 12px 20px;
      border-right: 0;
      border-bottom: 1px solid var(--border);
    }
    .brand,
    .logo {
      width: 30px;
      height: 30px;
    }
    .brand > div {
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
    .global-nav {
      grid-column: 3;
      border: 0;
      padding: 0;
      margin: 0;
    }
    .side-status {
      grid-column: 1 / -1;
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 12px;
    }
    .st + .st {
      padding-inline-start: 0;
    }
    .lang-select {
      width: auto;
      margin-inline-start: auto;
    }
  }
</style>
