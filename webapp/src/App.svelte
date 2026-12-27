<script lang="ts">
  import Sidebar from './lib/components/Sidebar.svelte';
  import ConfigConflict from './lib/components/ConfigConflict.svelte';
  import { connected, editor, configScan, setActiveDir } from './lib/stores';
  import { navigate, pendingNavDir, route } from './lib/router';
  import { t } from './lib/i18n';
  import ToastHost from './lib/components/ToastHost.svelte';
  import Home from './lib/pages/Home.svelte';
  import Schedule from './lib/pages/Schedule.svelte';
  import ConfigPage from './lib/pages/Config.svelte';
  import Settings from './lib/pages/Settings.svelte';
  import Plugins from './lib/pages/Plugins.svelte';
  import Advanced from './lib/pages/Advanced.svelte';
  import UpdatePage from './lib/pages/Update.svelte';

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
  const routeDir = $derived(
    scan.length === 0 ? current?.dir : scan.find((c) => c.dir === current?.dir)?.dir,
  );
  // 全局页没有配置目录，侧栏沿用最近选择的有效配置。
  const dir = $derived(
    routeDir ?? (scan.some((c) => c.dir === lastDir) ? lastDir : (scan[0]?.dir ?? '')),
  );
  const page = $derived(current?.page ?? 'home');
  const globalPage = $derived(current?.global ?? null);
  const selected = $derived(scan.find((c) => c.dir === dir));
  const currentName = $derived(selected?.name ?? dir);
  const configError = $derived(selected?.error);

  const active = $derived(routeDir && !configError ? editor(dir) : null);
  const generation = $derived(active?.generation);
  function editing(event: Event) {
    if (!active || !['advanced', 'settings', 'config', 'schedule'].includes(page)) return;
    const el = event.target;
    if (
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement &&
        ['text', 'number', 'password', 'email'].includes(el.type) &&
        !el.closest('.adv-tools'))
    )
      active.mark(el.closest<HTMLElement>('[data-config-key]')?.dataset.configKey);
  }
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
    setActiveDir(configError ? null : (routeDir ?? null));
  });
</script>

<div class="shell">
  <Sidebar {scan} {dir} {page} {globalPage} {currentName} {configError} />

  <main class="main" oninputcapture={editing}>
    {#if globalPage === 'update'}
      <UpdatePage />
    {:else if !routeDir}
      <div class="placeholder" role="status">
        {!$connected ? $t('等待后端连接…') : $t('暂无配置，请从配置操作中选择「新建」。')}
      </div>
    {:else if page === 'settings'}
      {#each [dir] as profileDir (profileDir + ':' + $generation)}
        <Settings dir={profileDir} {configError} />
      {/each}
    {:else if configError}
      <div class="placeholder config-error" role="alert">{configError}</div>
    {:else}
      {#each [dir] as profileDir (profileDir + ':' + $generation)}
        {#if page === 'home'}
          <Home dir={profileDir} />
        {:else if page === 'schedule'}
          <Schedule dir={profileDir} />
        {:else if page === 'config'}
          <ConfigPage dir={profileDir} />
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
