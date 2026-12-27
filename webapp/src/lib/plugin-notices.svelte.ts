import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { active, pluginRequest, type Catalog, type Job, type Plugin } from './plugins';

// 服务端只返回最近 32 条任务。保留未解决任务的标识和状态，不保存输入、结果或错误正文。
type Failure = Pick<
  Job,
  'config_id' | 'plugin_id' | 'action_id' | 'id' | 'updated_at' | 'state'
> & {
  timeout: boolean;
  removed?: boolean;
};
const storageKey = 'yab.pluginFailures';
function loadFailures(): Map<string, Failure> {
  try {
    const saved: Failure[] = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return new Map(saved.map((job) => [actionKey(job), job]));
  } catch {
    return new Map();
  }
}
function actionKey(job: Job) {
  return JSON.stringify([job.config_id, job.plugin_id, job.action_id]);
}
const failures = new SvelteMap(loadFailures());
function persist() {
  try {
    if (failures.size) localStorage.setItem(storageKey, JSON.stringify([...failures.values()]));
    else localStorage.removeItem(storageKey);
  } catch {
    // 本地存储不可用时仍在当前窗口保留待处理任务。
  }
}

function recordResults(jobs: Job[]) {
  // 接口按提交时间倒序，排队及并行执行时要按完成时间判断哪个结果更新。
  const latest = new SvelteMap<string, Job>();
  for (const job of jobs) {
    if (job.state !== 'failed' && job.state !== 'succeeded') continue;
    const key = actionKey(job);
    const previous = latest.get(key);
    if (!previous || job.updated_at > previous.updated_at) latest.set(key, job);
  }
  let changed = false;
  for (const [key, job] of latest) {
    const previous = failures.get(key);
    if (previous && (previous.id === job.id || previous.updated_at > job.updated_at)) continue;
    if (job.state === 'succeeded') {
      if (!failures.delete(key)) continue;
    } else {
      const { config_id, plugin_id, action_id, id, updated_at, state } = job;
      failures.set(key, {
        config_id,
        plugin_id,
        action_id,
        id,
        updated_at,
        state,
        timeout: job.error?.code === 'ACTION_TIMEOUT',
      });
    }
    changed = true;
  }
  if (changed) persist();
}

class PluginProfile {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  catalog = $state.raw<Catalog>({ plugins: [], errors: [] });
  jobs = $state.raw<Job[]>([]);
  error = $state('');
  pending = $derived.by(() =>
    [...failures.values()].filter(
      (job) =>
        job.config_id === this.dir &&
        !job.removed &&
        this.catalog.plugins.some((p) => p.id === job.plugin_id),
    ),
  );
  issues = $derived.by(() => {
    const ids = new SvelteSet<string>();
    for (const p of this.catalog.plugins) if (p.error?.code === 'TRUST_REQUIRED') ids.add(p.id);
    for (const job of this.pending) ids.add(job.plugin_id);
    return ids;
  });
  history = $derived.by<Job[]>(() => {
    const retained = this.pending.filter((f) => !this.jobs.some((job) => job.id === f.id));
    return retained.length ? [...this.jobs, ...retained] : this.jobs;
  });
  #controller = new AbortController();
  #catalogRequest?: Promise<Catalog>;
  #timer?: number;
  #revision = 0;
  #loading = false;

  loadCatalog() {
    const { signal } = this.#controller;
    return (this.#catalogRequest ??= pluginRequest<Catalog>(
      'catalog',
      { config_id: this.dir },
      signal,
    )
      .then((catalog) => {
        if (!signal.aborted) this.catalog = catalog;
        return catalog;
      })
      .finally(() => {
        if (!signal.aborted) this.#catalogRequest = undefined;
      }));
  }

  update(plugin: Plugin) {
    this.catalog = {
      ...this.catalog,
      plugins: this.catalog.plugins.map((p) => (p.id === plugin.id ? plugin : p)),
    };
  }

  removed(id: string) {
    // 卸载影响所有配置。服务端仍保留旧任务，重装同名插件时不能把它们重新标橙。
    for (const [key, job] of failures) {
      if (job.plugin_id === id) failures.set(key, { ...job, removed: true });
    }
    persist();
    this.catalog = { ...this.catalog, plugins: this.catalog.plugins.filter((p) => p.id !== id) };
  }

  async refreshJobs(changed?: Job) {
    if (this.#controller.signal.aborted || (!changed && this.#loading)) return;
    if (changed) this.jobs = [changed, ...this.jobs.filter((job) => job.id !== changed.id)];
    this.#loading = true;
    clearTimeout(this.#timer);
    const revision = ++this.#revision;
    try {
      const jobs = await pluginRequest<Job[]>(
        'jobs',
        { config_id: this.dir },
        this.#controller.signal,
      );
      if (revision !== this.#revision) return;
      this.error = '';
      this.jobs = jobs;
      recordResults(jobs);
    } catch (error) {
      if (revision !== this.#revision) return;
      this.error = String(error);
    }
    this.#loading = false;
    if (this.jobs.some(active)) this.#timer = window.setTimeout(() => this.refreshJobs(), 3000);
  }

  watch() {
    if (this.#controller.signal.aborted) this.#controller = new AbortController();
    void this.loadCatalog().catch(() => {});
    const refresh = () => void this.refreshJobs();
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      this.#revision++;
      this.#controller.abort();
      this.#catalogRequest = undefined;
      this.#loading = false;
      clearTimeout(this.#timer);
    };
  }
}

let current: PluginProfile | undefined;
let watched = $state.raw<PluginProfile>();
export function pluginProfile(dir: string) {
  if (current?.dir !== dir) current = new PluginProfile(dir);
  return current;
}
export function hasPluginIssues(dir: string) {
  return watched?.dir === dir && watched.issues.size > 0;
}
export function watchPlugins(dir: string) {
  const profile = pluginProfile(dir);
  watched = profile;
  return profile.watch();
}
