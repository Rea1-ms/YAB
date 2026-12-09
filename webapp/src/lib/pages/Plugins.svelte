<script lang="ts">
  import { onMount } from 'svelte';
  import PageLayout from '../components/PageLayout.svelte';
  import PluginFields from '../components/PluginFields.svelte';
  import { t, locale } from '../i18n';
  import {
    active,
    label,
    pluginRequest,
    readFields,
    selectedTool,
    type Catalog,
    type Job,
    type Plugin,
    type Settings,
    type Values,
  } from '../plugins';
  let { dir }: { dir: string } = $props();
  let catalog = $state<Catalog>({ plugins: [], errors: [] }),
    tool = $state<Plugin>(),
    settings = $state<Settings>(),
    actionId = $state('');
  let jobs = $state<Job[]>([]),
    error = $state(''),
    busy = $state(false);
  const action = $derived(tool?.actions.find((a) => a.id === actionId));
  function request<T>(cmd: string, data: Values = {}) {
    return pluginRequest<T>(cmd, { ...data, config_id: dir });
  }
  async function guarded(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await fn();
    } catch (e) {
      error = String(e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  }
  async function select(p?: Plugin, desired?: string) {
    tool = p;
    settings = undefined;
    actionId = p?.actions.find((a) => a.id === desired)?.id ?? p?.actions[0]?.id ?? '';
    if (p && p.state !== 'error')
      settings = await request<Settings>('settings', { plugin_id: p.id });
  }
  async function reload(id?: string, desired?: string) {
    catalog = await request<Catalog>('catalog');
    await select(catalog.plugins.find((p) => p.id === id) ?? catalog.plugins[0], desired);
  }
  async function history() {
    jobs = await request<Job[]>('jobs');
  }
  onMount(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (stopped) return;
      try {
        await history();
      } catch (e) {
        if (!stopped) error = String(e);
      }
      if (!stopped) timer = setTimeout(poll, jobs.some(active) ? 1200 : 5000);
    }
    const target = $selectedTool?.dir === dir ? $selectedTool : null;
    void guarded(() => reload(target?.plugin, target?.action));
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });
  async function enable(p: Plugin) {
    const trust = !p.enabled && p.source === 'external' && !p.trusted;
    if (
      trust &&
      !window.confirm($t('此外部插件可以使用当前系统账号的权限运行代码。确认信任并启用？'))
    )
      return;
    await request('enable', { plugin_id: p.id, enabled: !p.enabled, trust_code: trust });
    await reload(p.id, actionId);
  }
  async function install(file?: File) {
    if (!file) return;
    const installed = await pluginRequest<Plugin>('install', file);
    await reload(installed.id);
  }
  async function remove(p: Plugin) {
    if (!window.confirm($t('卸载会移除此插件及所有配置中的插件设置。继续？'))) return;
    await request('uninstall', { plugin_id: p.id });
    await reload();
  }
  function runId() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  }
  function save(e: SubmitEvent) {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    void guarded(async () => {
      if (tool && settings)
        settings = await request<Settings>('save', {
          plugin_id: tool.id,
          revision: settings.revision,
          values: readFields(form),
        });
    });
  }
  function run(e: SubmitEvent) {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    void guarded(async () => {
      if (!tool || !action) return;
      await request('run', {
        plugin_id: tool.id,
        action_id: action.id,
        request_id: runId(),
        input: readFields(form),
      });
      await history();
    });
  }
</script>

<PageLayout title="插件" wide>
  <div class="tools">
    <label class="btn">
      {$t('安装插件包')}<input
        type="file"
        accept=".zip"
        disabled={busy}
        onchange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          void guarded(() => install(file));
        }}
      />
    </label>
    <button class="btn" disabled={busy} onclick={() => guarded(() => reload(tool?.id, actionId))}>
      {$t('刷新')}
    </button>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#each catalog.errors as problem (problem)}<p role="alert">
      {problem.plugin_id ?? ''}
      {problem.message}
    </p>{/each}
  <div class="workspace">
    <nav aria-label={$t('插件')}>
      {#each catalog.plugins as p (p.id)}
        <button
          class="btn tool"
          class:chosen={tool?.id === p.id}
          disabled={busy}
          onclick={() => guarded(() => select(p))}
        >
          <strong>{label(p.name, $locale)}</strong><small>
            {p.enabled ? $t('已启用') : $t('未启用')}
          </small>
        </button>
      {/each}
    </nav>
    {#if tool}
      {@const p = tool}
      <section class="card">
        <h2>{label(p.name, $locale)}</h2>
        <p>{label(p.description, $locale)}</p>
        <small>{p.id} · {p.version} · {p.source === 'builtin' ? $t('内置') : $t('外部')}</small>
        <div class="tools">
          <button
            class="btn"
            disabled={busy || p.state === 'error'}
            onclick={() => guarded(() => enable(p))}
          >
            {p.enabled ? $t('停用') : $t('启用')}
          </button>
          {#if p.source === 'external'}<button
              class="btn"
              disabled={busy}
              onclick={() => guarded(() => remove(p))}
            >
              {$t('卸载')}
            </button>{/if}
        </div>
        {#if p.error}<p role="alert">{p.error.message}</p>{/if}
        {#if settings && Object.keys(p.settings_schema.properties ?? {}).length}
          {#key settings}<form onsubmit={save}>
              <h3>{$t('插件设置')}</h3>
              <PluginFields schema={p.settings_schema} values={settings.values} />
              <button class="btn" disabled={busy}>{$t('保存')}</button>
            </form>{/key}
        {/if}
        {#if action && p.enabled}
          <form onsubmit={run}>
            <label>
              <h3>{$t('运行动作')}</h3>
              <select class="input" bind:value={actionId} disabled={busy}>
                {#each p.actions as a (a.id)}<option value={a.id}>
                    {label(a.name, $locale)}
                  </option>{/each}
              </select>
            </label>
            {#key action}<p>{label(action.description, $locale)}</p>
              <PluginFields schema={action.input_schema} />{/key}
            <button class="btn" disabled={busy}>{$t('运行')}</button>
          </form>
        {/if}
      </section>
    {/if}
  </div>
  {#if jobs.length}
    <section class="card">
      <h2>{$t('插件任务')}</h2>
      {#each jobs as job (job.id)}
        {@const p = catalog.plugins.find((p) => p.id === job.plugin_id)}
        <details open={active(job)}>
          <summary>
            {label(p?.name, $locale) || job.plugin_id} · {label(
              p?.actions.find((a) => a.id === job.action_id)?.name,
              $locale,
            ) || job.action_id} · {$t(
              {
                queued: '等待中',
                running: '运行中',
                succeeded: '已完成',
                failed: '失败',
                cancelled: '已取消',
              }[job.state] ?? job.state,
            )}
          </summary>
          {#if active(job)}<button
              class="btn"
              disabled={busy}
              onclick={() =>
                guarded(async () => {
                  await request('cancel', { job_id: job.id });
                  await history();
                })}
            >
              {$t('取消')}
            </button>{/if}
          {#if job.error}<p role="alert">{job.error.message}</p>{/if}
          {#if job.result !== undefined}<pre>{JSON.stringify(job.result, null, 2)}</pre>{/if}
        </details>
      {/each}
    </section>
  {/if}
</PageLayout>

<style>
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    margin: 0.75rem 0;
  }
  .tools label {
    position: relative;
    cursor: pointer;
  }
  .tools input[type='file'] {
    position: absolute;
    inset: 0;
    opacity: 0;
    width: 100%;
    cursor: pointer;
  }
  .workspace {
    display: grid;
    grid-template-columns: minmax(11rem, 1fr) minmax(0, 3fr);
    gap: 1rem;
    align-items: start;
  }
  nav {
    display: grid;
    gap: 0.4rem;
  }
  .tool {
    display: grid;
    text-align: start;
    justify-items: start;
  }
  .chosen {
    outline: 2px solid var(--accent);
  }
  section {
    padding: 1rem;
    margin-bottom: 1rem;
  }
  form,
  details {
    margin-top: 1rem;
  }
  pre {
    overflow: auto;
    max-height: 24rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  small {
    opacity: 0.75;
  }
  @media (max-width: 720px) {
    .workspace {
      grid-template-columns: 1fr;
    }
  }
</style>
