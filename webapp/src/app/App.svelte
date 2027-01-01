<script lang="ts">
  import { get } from 'svelte/store';
  import { watchProfiles, subscribeProfile, subscribeConfig } from './subscriptions';
  import { providePageLocation } from '../shared/utils/page-memory';
  import Sidebar from './Sidebar.svelte';
  import ConfigConflict from '../features/profile/ConfigConflict.svelte';
  import { connected, configScan } from '../shared/api/connection';
  import { editor, getDirStores } from '../features/profile/stores';
  import {
    additions,
    panelNotices,
    type PanelNotices,
    type ItemNotice,
  } from '../features/profile/notices.svelte';
  import { watchSettings } from '../features/settings/settings-notices.svelte';
  import { watchPlugins } from '../features/plugins/plugin-notices.svelte';
  import { watchHelp } from '../features/update/help-notices.svelte';
  import { navigate, pendingNavDir, route } from './router';
  import { t } from '../shared/i18n';
  import ToastHost from '../shared/ui/ToastHost.svelte';
  import Home from '../pages/Home.svelte';
  import Game from '../pages/Game.svelte';
  import Schedule from '../pages/Schedule.svelte';
  import ConfigPage from '../pages/Config.svelte';
  import Settings from '../pages/Settings.svelte';
  import Plugins from '../pages/Plugins.svelte';
  import Advanced from '../pages/Advanced.svelte';
  import UpdatePage from '../pages/Update.svelte';

  providePageLocation(() => {
    const current = get(route);
    return { dir: current?.dir, key: current?.global ?? current?.page ?? 'home' };
  });
  $effect(watchProfiles);
  const LAST_DIR_KEY = 'baas.lastConfigDir';

  function readLastDir(): string {
    try {
      return localStorage.getItem(LAST_DIR_KEY) ?? '';
    } catch {
      return '';
    }
  }

  const current = $derived($route);
  const scan = $derived($configScan);
  let lastDir = $state(readLastDir());
  const routeDir = $derived(scan.find((c) => c.dir === current?.dir)?.dir);
  // 全局页没有配置目录，侧栏沿用最近选择的有效配置。
  const dir = $derived(
    routeDir ?? (scan.some((c) => c.dir === lastDir) ? lastDir : (scan[0]?.dir ?? '')),
  );
  const page = $derived(current?.page ?? 'home');
  const globalPage = $derived(current?.global ?? null);
  const selected = $derived(scan.find((c) => c.dir === dir));
  const currentName = $derived(selected?.name ?? dir);
  const configError = $derived(selected?.error);

  const active = $derived(dir && !configError ? editor(dir) : null);
  const generation = $derived(active?.generation);
  const profile = $derived(routeDir && active ? getDirStores(dir) : undefined);
  const panels = $derived(profile?.panels);
  const args = $derived(profile?.args);
  import { getEvents } from '../features/scheduler/state';
  const events = $derived(profile ? getEvents(dir) : undefined);
  let notices = $state.raw<PanelNotices>(new Map());
  let tasks = $state.raw<ReadonlyMap<string, ItemNotice>>(new Map());
  let pages = $state.raw<Record<string, { unread: boolean; attention: boolean }>>({});
  $effect(() => {
    if ($panels && $args) {
      const next = panelNotices(dir, $panels, $args);
      const summary: typeof pages = {};
      for (const panel of $panels.panels) {
        const badge = next.get(panel.id);
        if (!badge) continue;
        const status = (summary[panel.page] ??= { unread: false, attention: false });
        status.unread ||= badge.unread;
        status.attention ||= badge.attention;
      }
      notices = next;
      pages = summary;
    } else if (!globalPage) {
      notices = new Map();
      pages = {};
    }
  });
  $effect(() => {
    if ($events)
      tasks = additions(
        `yab.seen.${encodeURIComponent(dir)}.tasks`,
        $events.map((e) => e.func_name),
      );
    else if (!globalPage) tasks = new Map();
  });
  $effect(() => watchHelp());
  $effect(() => watchSettings(configError ? '' : dir));
  $effect(() => {
    if (dir && !configError && $connected) return watchPlugins(dir);
  });
  $effect(() => {
    if (!routeDir || scan.length === 0 || routeDir === lastDir) return;
    lastDir = routeDir;
    try {
      localStorage.setItem(LAST_DIR_KEY, routeDir);
    } catch {
      return;
    }
  });

  $effect(() => {
    const r = current;
    const list = scan;
    const pend = $pendingNavDir;
    if (pend && list.some((c) => c.dir === pend)) {
      pendingNavDir.set(null);
      navigate(pend, 'home');
      return;
    }
    if (r?.global || !dir) return;
    if (!r || (!routeDir && pend !== r.dir)) navigate(dir, 'home');
  });

  // 切换激活配置：订阅/退订对应 topic；进入全局页时退订全部
  $effect(() => {
    if (dir && !configError) return subscribeConfig(dir);
  });
  $effect(() => {
    if (routeDir && !configError) return subscribeProfile(routeDir);
  });
</script>

<span hidden id="new-notice">{$t('有新内容')}</span>
<span hidden id="attention-notice">{$t('有待处理事项')}</span>
<span hidden id="release-notice">{$t('有新版本可用')}</span>
<div class="shell">
  <Sidebar
    {scan}
    {dir}
    {page}
    {globalPage}
    {currentName}
    {configError}
    {pages}
    newTasks={tasks.size > 0}
  />

  <main class="main">
    {#if globalPage === 'update'}
      <UpdatePage />
    {:else if !routeDir}
      <div class="placeholder" role="status">
        {!$connected ? $t('等待后端连接…') : $t('暂无配置，请从配置操作中选择「新建」。')}
      </div>
    {:else if page === 'settings'}
      {#each [dir] as profileDir (profileDir + ':' + $generation)}
        <Settings dir={profileDir} {configError} {notices} />
      {/each}
    {:else if configError}
      <div class="placeholder config-error" role="alert">{configError}</div>
    {:else}
      {#each [dir] as profileDir (profileDir + ':' + $generation)}
        {#if page === 'home'}
          <Home dir={profileDir} />
        {:else if page === 'schedule'}
          <Schedule dir={profileDir} {tasks} {notices} />
        {:else if page === 'config'}
          <ConfigPage dir={profileDir} {notices} />
        {:else if page === 'game'}
          <Game dir={profileDir} />
        {:else if page === 'plugins'}
          <Plugins dir={profileDir} />
        {:else}
          <Advanced dir={profileDir} />
        {/if}
      {/each}
    {/if}
  </main>
</div>

{#if active}<ConfigConflict {dir} profile={active} />{/if}
<ToastHost />

<style>
  .shell {
    display: flex;
    height: 100%;
  }
  .main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .config-error {
    overflow-wrap: anywhere;
  }
  .placeholder {
    margin: auto;
    color: var(--muted);
  }
  @media (max-width: 620px) {
    .shell {
      flex-direction: column;
    }
  }
</style>
