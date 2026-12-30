import { validatePlugin, type Replies } from './responses';
import { writable } from 'svelte/store';
import { requestJson } from '../../shared/api/request';

export type Label = string | Record<string, string>;
export interface Field {
  type: string;
  title?: Label;
  description?: Label;
  default?: unknown;
  enum?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  properties?: Record<string, Field>;
  items?: Field;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  required?: string[];
}
export type Values = Record<string, unknown>;
export interface Action {
  id: string;
  name: Label;
  description?: Label;
  input_schema: Field;
  execution: string;
}
export interface Plugin {
  id: string;
  name: Label;
  description: Label;
  version: string;
  source: string;
  trusted: boolean;
  state: string;
  enabled: boolean;
  settings_schema: Field;
  actions: Action[];
  permissions: string[];
  contributions?: { home?: { id: string; title: Label; action_id: string }[] };
  error?: { code: string; message: string };
}
export interface Catalog {
  plugins: Plugin[];
  errors: { plugin_id?: string; message: string }[];
}
export interface Settings {
  revision: number;
  values: Values;
}
export interface Job {
  id: string;
  config_id: string;
  plugin_id: string;
  action_id: string;
  state: string;
  updated_at: number;
  result?: unknown;
  error?: { code: string; message: string };
}
export function label(text: Label | undefined, lang: string) {
  if (!text || typeof text === 'string') return text ?? '';
  return text[lang.split('_')[0]] || text.en || Object.values(text)[0] || '';
}
export const selectedTool = writable<{ dir: string; plugin: string; action?: string } | null>(null);
export const active = (job: Job) => job.state === 'queued' || job.state === 'running';
export async function pluginRequest<K extends keyof Replies>(
  command: K,
  data: Values | File,
  signal?: AbortSignal,
): Promise<Replies[K]> {
  const upload = data instanceof File;
  return requestJson<Replies[K]>(
    '/api/plugins/' + command,
    {
      method: 'POST',
      signal,
      headers: {
        'X-YAB-Plugin': '1',
        'Content-Type': upload ? 'application/zip' : 'application/json',
      },
      body: upload ? data : JSON.stringify(data),
    },
    undefined,
    (value): asserts value is Replies[K] => validatePlugin(command, value),
  );
}
export function initialValue(field: Field): unknown {
  if (field.default !== undefined) return JSON.parse(JSON.stringify(field.default));
  if (field.enum?.length) return field.enum[0];
  switch (field.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(field.properties ?? {})
          .filter(([key, child]) => child.default !== undefined || field.required?.includes(key))
          .map(([key, child]) => [key, initialValue(child)]),
      );
    case 'array':
      return Array.from({ length: field.minItems ?? 0 }, () => initialValue(field.items!));
    case 'integer':
    case 'number':
      return field.minimum ?? 0;
    case 'null':
      return null;
    case 'boolean':
      return false;
    default:
      return '';
  }
}
export function readFields(form: HTMLFormElement): Values {
  return JSON.parse(String(new FormData(form).get('plugin-values') ?? '{}'));
}
