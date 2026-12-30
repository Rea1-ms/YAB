<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { pluginProfile } from '../plugin-notices.svelte';
  import { createAutoSave } from '../auto-save';
  import SaveStatus from '../components/SaveStatus.svelte';
  import { toast } from '../toast';
  import Switch from '../components/Switch.svelte';
  import PageLayout from '../components/PageLayout.svelte';
  import PluginFields from '../components/PluginFields.svelte';
  import { t, locale } from '../i18n';
  import {
    active,
    label,
    pluginRequest,
    readFields,
    selectedTool,
    type Job,
    type Plugin,
    type Settings,
    type Values,
  } from '../plugins';
  let { dir }: { dir: string } = $props();
  const profile = untrack(() => pluginProfile(dir));
  const catalog = $derived(profile.catalog);
  let tool = $state<Plugin>(),
    settings = $state<Settings>(),
    actionId = $state('');
  let error = $state(''),
    busy = $state(false);
  let saves = $state.raw(createAutoSave());
  let settingsForm = $state<HTMLFormElement>();
  let fileInput: HTMLInputElement;
  const enabledId = $props.id();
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
    await saves.flush();
    saves = createAutoSave();
    tool = p;
    settings = undefined;
    actionId = p?.actions.find((a) => a.id === desired)?.id ?? p?.actions[0]?.id ?? '';
    if (p && p.state !== 'error')
      settings = await request<Settings>('settings', { plugin_id: p.id });
  }
  async function reload(id?: string, desired?: string) {
    void profile.refreshJobs();
    const catalog = await profile.loadCatalog();
    await select(catalog.plugins.find((p) => p.id === id) ?? catalog.plugins[0], desired);
  }
  onMount(() => {
    const target = $selectedTool?.dir === dir ? $selectedTool : null;
    void guarded(() => reload(target?.plugin, target?.action));
    return () => {
      void saves.flush();
    };
  });
  async function enable(p: Plugin) {
    const trust = !p.enabled && p.source === 'external' && !p.trusted;
    if (
      trust &&
      !window.confirm($t('此外部插件可以使用当前系统账号的权限运行代码。确认信任并启用？'))
    )
      return;
    const updated = await request<Plugin>('enable', {
      plugin_id: p.id,
      enabled: !p.enabled,
      trust_code: trust,
    });
    tool = updated;
    profile.update(updated);
  }
  async function install(file?: File) {
    if (!file) return;
    const installed = await pluginRequest<Plugin>('install', file);
    await reload(installed.id);
  }
  async function remove(p: Plugin) {
    if (!window.confirm($t('卸载会移除此插件及所有配置中的插件设置。继续？'))) return;
    await saves.flush();
    await request('uninstall', { plugin_id: p.id });
    profile.removed(p.id);
    await reload();
  }
  function runId() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  }
  function save(values: Values, typing = false) {
    if (!tool || !settings || !settingsForm) return;
    const pluginId = tool.id;
    const configId = dir;
    const current = settings;
    const form = settingsForm;
    async function persist() {
      if (!form.reportValidity()) return false;
      try {
        const saved = await pluginRequest<Settings>('save', {
          config_id: configId,
          plugin_id: pluginId,
          revision: current.revision,
          values,
        });
        current.revision = saved.revision;
        return true;
      } catch (e) {
        toast('error', e instanceof Error ? e.message : String(e));
        return false;
      }
    }
    if (typing) saves.schedule(persist);
    else void saves.commit(persist);
  }
  function run(e: SubmitEvent) {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    void guarded(async () => {
      if (!tool || !action || !(await saves.flush(true))) return;
      const job = await request<Job>('run', {
        plugin_id: tool.id,
        action_id: action.id,
        request_id: runId(),
        input: readFields(form),
      });
      await profile.refreshJobs(job);
    });
  }
</script>

<PageLayout title="插件" maxWidth={1180}>
  {#snippet actions()}
    <div class="tools">
      <button class="btn" disabled={busy} onclick={() => fileInput.click()}>
        {$t('安装插件包')}
      </button>
      <input
        hidden
        bind:this={fileInput}
        type="file"
        accept=".zip"
        disabled={busy}
        onchange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          void guarded(() => install(file));
        }}
      />
      <button class="btn" disabled={busy} onclick={() => guarded(() => reload(tool?.id, actionId))}>
        {$t('刷新')}
      </button>
    </div>
  {/snippet}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if profile.error}<p role="alert">{profile.error}</p>{/if}
  {#each catalog.errors as problem (problem)}<p role="alert">
      {problem.plugin_id ?? ''}
      {problem.message}
    </p>{/each}
  <div class="workspace">
    <nav class="card" aria-label={$t('插件')}>
      {#each catalog.plugins as p (p.id)}
        {@const attention = profile.issues.has(p.id)}
        <button
          class="btn tool"
          class:attention
          aria-describedby={attention ? 'attention-notice' : undefined}
          aria-current={tool?.id === p.id ? 'true' : undefined}
          disabled={busy}
          onclick={() => tool?.id !== p.id && guarded(() => select(p))}
        >
          <span class="dot" class:enabled={p.enabled}></span><strong>
            {label(p.name, $locale)}
          </strong><small class="dim">
            {p.enabled ? $t('已启用') : $t('未启用')}
          </small>
        </button>
      {:else}
        {#if !busy && !error}<p class="dim">{$t('暂无插件，可点击上方「安装插件包」。')}</p>{/if}
      {/each}
    </nav>
    {#if tool}
      {@const p = tool}
      <section class="card settings-card detail">
        <header class="detail-head">
          <div class="intro">
            <div class="identity">
              <h2><label class="switch-label" for={enabledId}>{label(p.name, $locale)}</label></h2>
              <span class="tag">{p.version}</span>
              <span class="tag">{p.source === 'builtin' ? $t('内置') : $t('外部')}</span>
            </div>
            <p class="hint">{label(p.description, $locale)}</p>
            <small class="dim mono">{p.id}</small>
          </div>
          <div class="tools">
            <Switch
              id={enabledId}
              label={`${$t('启用')} · ${label(p.name, $locale)}`}
              checked={p.enabled}
              disabled={busy || p.state === 'error'}
              onchange={() => guarded(() => enable(p))}
            />
            {#if p.source === 'external'}<button
                class="btn"
                disabled={busy}
                onclick={() => guarded(() => remove(p))}
              >
                {$t('卸载')}
              </button>{/if}
          </div>
        </header>
        {#if p.error}<p role="alert">{p.error.message}</p>{/if}
        {#if settings && Object.keys(p.settings_schema.properties ?? {}).length}
          {#key settings}<form
              bind:this={settingsForm}
              onsubmit={(e) => {
                e.preventDefault();
                void saves.flush(true);
              }}
              onfocusout={() => void saves.flush()}
            >
              <h3>{$t('插件设置')}</h3>
              <div inert={busy}>
                <PluginFields schema={p.settings_schema} values={settings.values} onedit={save} />
                <SaveStatus queue={saves} />
              </div>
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
            {#key action}<p class="hint">{label(action.description, $locale)}</p>
              <PluginFields schema={action.input_schema} />{/key}
            <footer>
              <button class="btn primary" disabled={busy}>
                {$t('运行')}
              </button>
            </footer>
          </form>
        {/if}
      </section>
    {/if}
    {#if profile.history.length}
      <section class="card settings-card history">
        <h2>{$t('插件任务')}</h2>
        {#each profile.history as job (job.id)}
          {@const p = catalog.plugins.find((p) => p.id === job.plugin_id)}
          {@const failure = profile.pending.find((f) => f.id === job.id)}
          <details open={active(job)}>
            <summary
              class:attention={!!failure}
              aria-describedby={failure ? 'attention-notice' : undefined}
            >
              {label(p?.name, $locale) || job.plugin_id} · {label(
                p?.actions.find((a) => a.id === job.action_id)?.name,
                $locale,
              ) || job.action_id} · {$t(
                {
                  queued: '等待中',
                  running: '运行中',
                  succeeded: '已完成',
                  failed:
                    failure?.timeout || job.error?.code === 'ACTION_TIMEOUT' ? '超时' : '失败',
                  cancelled: '已取消',
                }[job.state] ?? job.state,
              )}
            </summary>
            {#if active(job)}<button
                class="btn"
                disabled={busy}
                onclick={() =>
                  guarded(async () => {
                    const cancelled = await request<Job>('cancel', { job_id: job.id });
                    await profile.refreshJobs(cancelled);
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
  </div>
</PageLayout>

<style>
  .tools,
  .identity {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .workspace {
    display: grid;
    grid-template-columns: 250px minmax(0, 880px);
    gap: var(--page-card-gap) 20px;
    align-items: start;
  }
  nav {
    display: grid;
    gap: 2px;
    padding: 6px;
  }
  .tool {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    text-align: start;
    gap: 8px;
    background: transparent;
    border: 1px solid transparent;
    padding: 9px 10px;
  }
  .tool.attention {
    grid-template-columns: auto 1fr auto auto;
  }
  .tool strong {
    overflow-wrap: anywhere;
  }
  .tool[aria-current='true'] {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .dot {
    width: 7px;
    height: 7px;
    background: var(--faint);
    border-radius: 50%;
  }
  .dot.enabled {
    background: var(--ok);
  }
  .detail {
    padding: 0;
    overflow-wrap: anywhere;
  }
  .detail-head,
  form {
    padding: clamp(14px, 2vw, 20px);
  }
  .detail-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .identity h2 {
    margin: 0;
  }
  .tag {
    color: var(--muted);
    font-size: 11px;
    border-radius: 4px;
    padding: 2px 6px;
    background: var(--panel2);
  }
  .intro {
    min-width: 0;
    display: grid;
    gap: 5px;
  }
  form {
    border-top: 1px solid var(--border);
  }
  h3 {
    font-size: 14px;
    margin: 0 0 8px;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .history {
    grid-column: 2;
  }
  details + details {
    border-top: 1px solid var(--border);
  }
  details {
    padding-block: 8px;
  }
  pre {
    overflow: auto;
    max-height: 24rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  @container (max-width:720px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
    }
    nav {
      grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
    }
    .history {
      grid-column: 1;
    }
  }
</style>
