<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { pluginProfile } from './plugin-notices.svelte';
  import { createAutoSave } from '../../shared/utils/auto-save';
  import SaveStatus from '../../shared/ui/SaveStatus.svelte';
  import { toast } from '../../shared/utils/toast';
  import Switch from '../../shared/ui/Switch.svelte';
  import PluginFields from './PluginFields.svelte';
  import { t, locale } from '../../shared/i18n';
  import {
    label,
    pluginRequest,
    readFields,
    selectedTool,
    type Plugin,
    type Settings,
    type Values,
  } from './plugins';
  let { dir, busy = $bindable(false) }: { dir: string; busy?: boolean } = $props();
  const profile = untrack(() => pluginProfile(dir));
  const catalog = $derived(profile.catalog);
  let tool = $state<Plugin>(),
    settings = $state<Settings>(),
    actionId = $state('');
  let error = $state('');
  let saves = $state.raw(createAutoSave());
  let settingsForm = $state<HTMLFormElement>();

  import PluginList from './PluginList.svelte';
  import PluginHistory from './PluginHistory.svelte';
  import { redact } from '../../shared/utils/privacy';
  function cancel(id: string) {
    return guarded(async () => {
      const job = await request('cancel', { job_id: id });
      await profile.refreshJobs(job);
    });
  }
  const enabledId = $props.id();
  const action = $derived(tool?.actions.find((a) => a.id === actionId));
  import type { Replies } from './responses';
  function request<K extends keyof Replies>(cmd: K, data: Values = {}) {
    return pluginRequest(cmd, { ...data, config_id: dir });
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
    if (!(await saves.flush(true))) return;
    saves = createAutoSave();
    tool = p;
    settings = undefined;
    actionId = p?.actions.find((a) => a.id === desired)?.id ?? p?.actions[0]?.id ?? '';
    if (p && p.state !== 'error') settings = await request('settings', { plugin_id: p.id });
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
    const updated = await request('enable', {
      plugin_id: p.id,
      enabled: !p.enabled,
      trust_code: trust,
    });
    tool = updated;
    profile.update(updated);
  }
  async function install(file?: File) {
    if (!file) return;
    const installed = await pluginRequest('install', file);
    await reload(installed.id);
  }
  async function remove(p: Plugin) {
    if (!window.confirm($t('卸载会移除此插件及所有配置中的插件设置。继续？'))) return;
    if (!(await saves.flush(true))) return;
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
        const saved = await pluginRequest('save', {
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
      const job = await request('run', {
        plugin_id: tool.id,
        action_id: action.id,
        request_id: runId(),
        input: readFields(form),
      });
      await profile.refreshJobs(job);
    });
  }
  export function installPackage(file?: File) {
    return guarded(() => install(file));
  }
  export function refresh() {
    return guarded(() => reload(tool?.id, actionId));
  }
</script>

{#if error}<p role="alert">{redact(error)}</p>{/if}
{#if profile.error}<p role="alert">{redact(profile.error)}</p>{/if}
{#each catalog.errors as problem (problem)}
  <p role="alert">
    {problem.plugin_id ?? ''}
    {redact(problem.message)}
  </p>
{/each}
<div class="workspace">
  <PluginList {profile} {tool} {busy} {error} select={(p) => guarded(() => select(p))} />
  {#if tool}
    {const p = $derived(tool)}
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
          {#if p.source === 'external'}
            <button class="btn" disabled={busy} onclick={() => guarded(() => remove(p))}>
              {$t('卸载')}
            </button>
          {/if}
        </div>
      </header>
      {#if p.error}<p role="alert">{redact(p.error.message)}</p>{/if}
      {#if settings && Object.keys(p.settings_schema.properties ?? {}).length}
        {#key settings}
          <form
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
          </form>
        {/key}
      {/if}
      {#if action && p.enabled}
        <form onsubmit={run}>
          <label>
            <h3>{$t('运行动作')}</h3>
            <select class="input" bind:value={actionId} disabled={busy}>
              {#each p.actions as a (a.id)}
                <option value={a.id}>
                  {label(a.name, $locale)}
                </option>
              {/each}
            </select>
          </label>
          {#key action}
            <p class="hint">{label(action.description, $locale)}</p>
            <PluginFields schema={action.input_schema} />
          {/key}
          <footer>
            <button class="btn primary" disabled={busy}>
              {$t('运行')}
            </button>
          </footer>
        </form>
      {/if}
    </section>
  {/if}
  <PluginHistory {profile} {busy} {cancel} />
</div>

<style>
  .identity {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    flex-wrap: wrap;
  }
  .workspace {
    display: grid;
    grid-template-columns: 250px minmax(0, 880px);
    gap: var(--page-card-gap) var(--space-20);
    align-items: start;
  }
  .detail {
    padding: 0;
    overflow-wrap: anywhere;
  }
  .detail-head,
  form {
    padding: clamp(var(--space-14), 2vw, var(--space-20));
  }
  .detail-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-12);
  }
  .identity h2 {
    margin: 0;
  }
  .tag {
    color: var(--muted);
    font-size: var(--font-size-tiny);
    border-radius: var(--radius-xs);
    padding: var(--space-2) var(--space-6);
    background: var(--panel2);
  }
  .intro {
    min-width: 0;
    display: grid;
    gap: var(--space-5);
  }
  form {
    border-top: 1px solid var(--border);
  }
  h3 {
    font-size: var(--font-size-body);
    margin: 0 0 var(--space-8);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    padding-top: var(--space-10);
    border-top: 1px solid var(--border);
  }
  @container (max-width:720px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
