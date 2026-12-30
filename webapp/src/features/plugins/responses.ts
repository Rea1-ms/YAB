import type { Catalog, Job, Plugin, Settings } from './plugins';
export interface Replies {
  catalog: Catalog;
  install: Plugin;
  enable: Plugin;
  settings: Settings;
  save: Settings;
  run: Job;
  cancel: Job;
  jobs: Job[];
  uninstall: { plugin_id: string; uninstalled: true };
}
function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
const text = (x: unknown) => typeof x === 'string';
const label = (x: unknown) => text(x) || (record(x) && Object.values(x).every(text));
const error = (x: unknown) => record(x) && text(x.message);
function field(x: unknown, depth = 0): boolean {
  if (!record(x) || depth > 8 || !text(x.type)) return false;
  if (x.enum !== undefined && !Array.isArray(x.enum)) return false;
  if (x.type === 'array')
    return (
      field(x.items, depth + 1) &&
      [x.minItems ?? 0, x.maxItems ?? 256].every(
        (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 256,
      )
    );
  if (x.type === 'object')
    return (
      record(x.properties) &&
      Object.values(x.properties).every((v) => field(v, depth + 1)) &&
      (!('required' in x) || (Array.isArray(x.required) && x.required.every(text)))
    );
  return ['string', 'integer', 'number', 'boolean', 'null'].includes(x.type);
}
function plugin(x: unknown) {
  if (
    !record(x) ||
    !text(x.id) ||
    !label(x.name) ||
    !text(x.version) ||
    !text(x.source) ||
    !text(x.state) ||
    typeof x.enabled !== 'boolean' ||
    typeof x.trusted !== 'boolean' ||
    !field(x.settings_schema) ||
    !Array.isArray(x.actions)
  )
    return false;
  if (x.error !== undefined && !error(x.error)) return false;
  return x.actions.every(
    (a: unknown) =>
      record(a) && text(a.id) && label(a.name) && field(a.input_schema) && text(a.execution),
  );
}
function job(x: unknown) {
  return (
    record(x) &&
    [x.id, x.config_id, x.plugin_id, x.action_id, x.state].every(text) &&
    Number.isFinite(x.updated_at) &&
    (x.error === undefined || error(x.error))
  );
}
function settings(x: unknown) {
  return record(x) && Number.isSafeInteger(x.revision) && record(x.values);
}
const checks: Record<keyof Replies, (x: unknown) => boolean> = {
  catalog: (x) =>
    record(x) &&
    Array.isArray(x.plugins) &&
    x.plugins.every(plugin) &&
    Array.isArray(x.errors) &&
    x.errors.every(error),
  install: plugin,
  enable: plugin,
  run: job,
  cancel: job,
  jobs: (x) => Array.isArray(x) && x.every(job),
  settings,
  save: settings,
  uninstall: (x) => record(x) && text(x.plugin_id) && x.uninstalled === true,
};
export function validatePlugin<K extends keyof Replies>(
  command: K,
  value: unknown,
): asserts value is Replies[K] {
  if (!checks[command](value)) throw new Error('插件接口响应格式错误：' + command);
}
