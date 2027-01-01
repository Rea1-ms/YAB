import { configFields, eventFields } from './generated';
import type {
  ConfigArgs,
  Coupon,
  EventItem,
  Feed,
  LogEntry,
  RpcCall,
  RpcMethods,
  ServerData,
} from './types';

type Check = (value: unknown, path: string) => void;
type Rules = Record<string, Check>;

function invalid(path: string, expected: string): never {
  // Never echo the offending value. Snapshots can contain passwords and notification tokens.
  throw new Error(`后端数据格式错误：${path} 应为${expected}`);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const record: Check = (v, p) => {
  if (!isPlainObject(v)) invalid(p, '对象');
};
const text: Check = (v, p) => {
  if (typeof v !== 'string') invalid(p, '字符串');
};
const name: Check = (v, p) => {
  if (typeof v !== 'string' || !v) invalid(p, '非空字符串');
};
const number: Check = (v, p) => {
  if (!Number.isFinite(v)) invalid(p, '有限数字');
};
const bool: Check = (v, p) => {
  if (typeof v !== 'boolean') invalid(p, '布尔值');
};
const oneOf =
  (...options: unknown[]): Check =>
  (v, p) => {
    if (!options.includes(v)) invalid(p, options.map(String).join(' / '));
  };
const nullable =
  (check: Check): Check =>
  (v, p) => {
    if (v !== null) check(v, p);
  };
const list =
  (check?: Check): Check =>
  (v, p) => {
    if (!Array.isArray(v)) invalid(p, '数组');
    if (check) for (let i = 0; i < v.length; i++) check(v[i], `${p}[${i}]`);
  };
const strings = list(text);
const dictionary: Check = (v, p) => {
  if (!isPlainObject(v)) invalid(p, '对象');
  for (const key in v) text(v[key], `${p}.*`);
};
function shape(required: Rules, optional: Rules = {}): Check {
  return (v, p) => {
    if (!isPlainObject(v)) invalid(p, '对象');
    for (const key in required) required[key](v[key], `${p}.${key}`);
    for (const key in optional) if (Object.hasOwn(v, key)) optional[key](v[key], `${p}.${key}`);
  };
}

function clock(value: unknown, path: string, reset = false) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value.some(
      (part, index) => !Number.isInteger(part) || (reset && (part < 0 || part > (index ? 59 : 23))),
    )
  ) {
    invalid(path, '有效的 [时, 分, 秒]');
  }
}
type GeneratedKind =
  | (typeof configFields)[keyof typeof configFields]
  | (typeof eventFields)[keyof typeof eventFields];
const generated: Rules = {
  boolean: bool,
  string: text,
  number,
  'Record<string, unknown>': record,
  'string | number': (v, p) => {
    if (typeof v !== 'string') number(v, p);
  },
  '(boolean | number)[]': list(oneOf(true, false, 0, 1)),
  'unknown[]': list(),
  'string[]': strings,
  'number[]': list(number),
  'string[][]': list(strings),
  EventName: name,
  'Hms[]': list((v, p) => clock(v, p, true)),
  'DisabledRange[]': list((v, p) => {
    if (!Array.isArray(v) || v.length !== 2) invalid(p, '起止时间对');
    clock(v[0], `${p}[0]`);
    clock(v[1], `${p}[1]`);
  }),
} satisfies Record<Exclude<GeneratedKind, 'unknown'>, Check>;
function rulesFor(fields: Record<string, string>) {
  const result: Rules = {};
  for (const [key, kind] of Object.entries(fields)) {
    if (kind === 'unknown') continue;
    result[key] = generated[kind];
  }
  return result;
}
const configRules = rulesFor(configFields);
const revision = { _revision: name };
const shopReview = { CommonShopListNeedsReview: bool, TacticalChallengeShopListNeedsReview: bool };
const configEnvelope = shape({}, { ...revision, ...shopReview });
export function validateConfig(value: unknown, path = 'ConfigArg'): asserts value is ConfigArgs {
  if (!isPlainObject(value)) invalid(path, '配置对象');
  configEnvelope(value, path);
  for (const key in value) {
    if (!Object.hasOwn(configRules, key)) continue;
    // Server keeps invalid selections available for explicit review and reset.
    if (Object.hasOwn(shopReview, key + 'NeedsReview') && value[key + 'NeedsReview'] === true) {
      if (!Array.isArray(value[key])) invalid(`${path}.${key}`, '数组');
    } else configRules[key](value[key], `${path}.${key}`);
  }
}
export function validateWrite([topic, method, args]: RpcCall) {
  if (!topic.startsWith('ConfigArg:') || method === 'push_test') return;
  if (method === 'set_fields') {
    validateConfig(args?.values, 'ConfigArg.set_fields');
    return;
  }
  const key = args?.key;
  if (typeof key !== 'string' || !key) invalid('ConfigArg.key', '配置键');
  if (Object.hasOwn(configRules, key)) configRules[key](args?.value, `ConfigArg.${key}`);
}
const event = shape(rulesFor(eventFields), revision);
export function validateEvents(value: unknown, path = 'EventConfig'): asserts value is EventItem[] {
  if (!Array.isArray(value)) invalid(path, '任务列表');
  const names = new Set<string>();
  for (const [index, item] of value.entries()) {
    event(item, `${path}[${index}]`);
    if (names.has(item.func_name)) invalid(`${path}[${index}].func_name`, '唯一任务标识');
    names.add(item.func_name);
  }
}
const log = shape({ l: oneOf(1, 2, 3, 4), m: text, t: number }, { id: text });
const logs = list(log);
export function diagnostics(value: unknown): asserts value is LogEntry[] {
  logs(value, 'diagnostics');
}
const meta = {
  version: text,
  ocr_ready: bool,
  ocr_error: nullable(text),
  screenshot_methods: strings,
  control_methods: strings,
  then_options: strings,
  servers: strings,
  multi_emulator_names: dictionary,
  event_names: dictionary,
  push_providers: list(shape({ id: name, label: text, required: strings, optional: strings })),
};
const state = { running: bool, button: text, current: text, waiting: strings };
const status = {
  mode: nullable(oneOf('scheduler', 'single')),
  run_id: nullable(text),
  started_at: nullable(number),
  ended_at: nullable(number),
  exit_code: nullable(number),
  runtime_device: nullable(text),
};
const option = shape({ value: text, label: text });
const field = shape(
  { type: name, label: text },
  {
    key: text,
    help: text,
    min: number,
    max: number,
    coerce: text,
    actions: list(shape({ label: text, task: text })),
    sweep_key: text,
    normal: bool,
    student_stages: list(shape({ student: text, stages: strings })),
    levels: strings,
    level_labels: strings,
  },
);
const options = list((v, p) => {
  if (typeof v !== 'string') option(v, p);
});
const products = list(shape({ name: text, price: number }, { currency: text }));
const fields = list((v, p) => {
  field(v, p);
  if (isPlainObject(v) && 'options' in v)
    (v.type === 'shop_checklist' ? products : options)(v.options, `${p}.options`);
});
const calendarRows = list(shape({ name, kind: text, start: number, end: number }));
const couponRows = list(
  shape({
    region: oneOf('Global'),
    code: name,
    reward: number,
    start: number,
    end: number,
    source: name,
  }),
);
const calendarSnapshot = shape({ stale: bool }, { updated: nullable(number), rows: calendarRows });
const couponSnapshot = shape({ stale: bool, rows: couponRows, updated: nullable(number) });

export function calendarFeed(value: unknown): asserts value is Feed {
  calendarSnapshot(value, 'calendar');
}

export function couponFeed(value: unknown): asserts value is Feed<Coupon> {
  couponSnapshot(value, 'coupons');
}

const receipt = oneOf('success', 'manual', 'pending');
const panels = shape(
  {
    panels: list(
      shape(
        { id: name, name: text, page: name, groups: list(shape({ title: text, fields })) },
        { tip: text },
      ),
    ),
    cards: list(),
  },
  {
    activity: shape({ server: text, id: text, revision: nullable(text) }),
    couponAndroid: bool,
    couponReceipts: (value, path) => {
      if (!isPlainObject(value)) invalid(path, '对象');
      for (const status of Object.values(value)) receipt(status, `${path}.*`);
    },
  },
);
const topics: Record<string, Rules> = {
  Meta: { full: shape(meta), set: shape({}, meta) },
  ConfigScan: { full: list(shape({ dir: name, name: text }, { error: text })) },
  ConfigArg: { full: validateConfig },
  EventConfig: { full: validateEvents },
  Panels: { full: panels },
  State: { full: shape(state, status), set: shape({}, { ...state, ...status }) },
  Log: { full: logs, add: (v, p) => (Array.isArray(v) ? logs : log)(v, p) },
};
export function validatePush(msg: unknown): asserts msg is ServerData {
  if (!isPlainObject(msg) || typeof msg.t !== 'string' || typeof msg.o !== 'string')
    invalid('WebSocket', '主题消息');
  const separator = msg.t.indexOf(':');
  const prefix = separator === -1 ? msg.t : msg.t.slice(0, separator);
  const global = prefix === 'Meta' || prefix === 'ConfigScan';
  if (global !== (separator === -1) || separator === msg.t.length - 1)
    invalid('WebSocket', '有效的主题地址');
  if (!Object.hasOwn(topics, prefix) || !Object.hasOwn(topics[prefix], msg.o))
    invalid('WebSocket', '支持的主题和操作');
  topics[prefix][msg.o](msg.v, prefix);
}

const listener = shape({ host: text, port: number });
const web = shape({ saved: listener, active: nullable(listener), port_override: bool });
const update = shape(
  {
    has_setup_toml: bool,
    current_version: text,
    upstream: nullable(shape({ repository: text, version: text, commit: text })),
  },
  { repo_url_http: text, get_remote_sha_method: text },
);
const asset = nullable(shape({ count: number }, { max: number, time: number }));
const assets = shape(
  {},
  {
    ap: asset,
    creditpoints: asset,
    pyroxene: asset,
    tactical_challenge_coin: asset,
    bounty_coin: asset,
    _pass: nullable(shape({}, { level: number })),
    'Keystone-Piece': nullable(number),
    Keystone: nullable(number),
  },
);
const configResult = shape({
  type: oneOf('ack', 'conflict'),
  snapshot: (v, p) => {
    validateConfig(v, p);
    name(v._revision, `${p}._revision`);
  },
});
const schedule = nullable(shape({ conflict: validateEvents }));
const empty = oneOf(null);
const replies: Record<string, Rules> = {
  Meta: {
    autosearch_adb: strings,
    connect_adb: shape({ serial: text }),
    webui_get: web,
    webui_save: web,
    update_get: update,
    update_save: update,
    sha_test: shape({ ok: bool }, { sha: nullable(text), elapsed: number, error: text }),
    help_list: list(shape({ lang: text, files: strings }, { revisions: dictionary })),
    help_content: shape({ html: text }),
  },
  State: { start: empty, stop: empty, run_task: empty },
  Panels: { mark_coupon: empty },
  ConfigScan: { add: empty, delete: empty, rename: configResult },
  ConfigArg: {
    set: configResult,
    set_fields: configResult,
    set_sweep: configResult,
    push_test: shape({ success: bool, message: text }),
  },
  EventConfig: { set_event: schedule, enable_all: schedule, refresh_all: schedule },
  Assets: { get: assets },
} satisfies { [K in keyof RpcMethods]: Record<RpcMethods[K], Check> };
export function validateReply(call: RpcCall, value: unknown) {
  const [topic, method] = call;
  const prefix = topic.split(':', 1)[0];
  replies[prefix][method](value, `${prefix}.${method}`);
}
