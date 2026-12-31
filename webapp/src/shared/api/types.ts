/** WS 协议消息与页面数据模型 */
import type {
  ConfigValues,
  CurrentPanelFieldType,
  EventItem,
  PanelCoercion,
  PanelPage,
  RpcMethods,
} from './generated';

export type {
  ConfigValues,
  DisabledRange,
  EventItem,
  EventName,
  Hms,
  PanelPage,
  RpcMethods,
} from './generated';

export type Region = 'CN' | 'Global' | 'JP';
export type GameEvent = {
  name: string;
  kind: string;
  start: number;
  end: number;
  exchange?: number;
  source?: string;
  activity?: string;
  maintenance?: boolean;
};
export type Coupon = {
  region: Region;
  code: string;
  reward: number;
  start: number;
  end: number;
  source: string;
};
export type Feed<T = GameEvent> = { rows?: T[]; updated?: number | null; stale: boolean };

/** Meta topic：全局元信息 */
export interface Meta {
  version: string;
  ocr_ready: boolean;
  ocr_error: string | null;
  screenshot_methods: string[];
  control_methods: string[];
  then_options: string[];
  servers: string[];
  multi_emulator_names: Record<string, string>;
  event_names: Record<string, string>;
  push_providers: PushProvider[];
}

export interface PushProvider {
  id: string;
  label: string;
  required: string[];
  optional: string[];
}

export interface PushChannel {
  provider: string;
  enabled: boolean;
  params: Record<string, unknown>;
  proxy?: string;
}

/** ConfigScan topic 条目 */
export interface ConfigEntry {
  dir: string;
  name: string;
  error?: string;
}

/** 日志级别：1 信息 2 警告 3 错误 4 严重 */
export type LogLevel = 1 | 2 | 3 | 4;

export interface LogEntry {
  id?: string;
  l: LogLevel;
  m: string;
  t: number; // epoch 秒
}

/** State topic：运行状态 */
export interface RuntimeState {
  mode?: 'scheduler' | 'single' | null;
  run_id?: string | null;
  started_at?: number | null;
  ended_at?: number | null;
  exit_code?: number | null;
  runtime_device?: string | null;
  running: boolean;
  button: string;
  current: string;
  waiting: string[];
}

/** EventConfig.set_event 允许修改除任务标识外的调度字段。 */
export type EventPatch = Partial<Omit<EventItem, 'func_name' | '_revision'>>;

export type ConfigKey = keyof ConfigValues;
export type ConfigValue<K extends string> = K extends ConfigKey ? ConfigValues[K] : unknown;

/** 表单草稿可能不完整，旧版配置和商店复核标记等动态字段按 unknown 读取。 */
export type ConfigArgs = Partial<ConfigValues> & { _revision?: string } & Record<string, unknown>;
export type ConfigWriteMethod = Extract<RpcMethods['ConfigArg'], 'set' | `set_${string}`>;

/** RPC 注册表按主题限制方法，只有全局主题不带配置目录。 */
export type RpcCall = {
  [Topic in keyof RpcMethods]: [
    topic: Topic extends 'Meta' | 'ConfigScan' ? Topic : `${Topic}:${string}`,
    method: RpcMethods[Topic],
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ];
}[keyof RpcMethods];

/** 服务端数据推送（full 覆盖 / add 追加 / set 局部合并） */
type Full<T> = { o: 'full'; v: T };
type Snapshot<T> = Full<T> | { o: 'set'; v: Partial<T> };
export interface TopicData {
  Meta: Snapshot<Meta>;
  ConfigScan: Full<ConfigEntry[]>;
  [topic: `ConfigArg:${string}`]: Full<ConfigArgs>;
  [topic: `EventConfig:${string}`]: Full<EventItem[]>;
  [topic: `Panels:${string}`]: Full<PanelsData>;
  [topic: `State:${string}`]: Snapshot<RuntimeState>;
  [topic: `Log:${string}`]: Full<LogEntry[]> | { o: 'add'; v: LogEntry | LogEntry[] };
}
export type ServerData<T extends keyof TopicData = keyof TopicData> = {
  [K in T]: { t: K } & TopicData[K];
}[T];

/** ---------- Panels topic：结构化面板 schema ---------- */

/** 旧版面板仍支持普通复选列表。 */
export type PanelFieldType = CurrentPanelFieldType | 'checklist';

/** select / checklist 选项：字符串或 {value,label}（由后端解析后下发） */
export type OptionItem = string | { value: string; label: string };

/** 商品行（shop_checklist options；tactical 行无 currency） */
export interface ShopRow {
  name: string;
  price: number;
  currency?: string;
}

/** actions 字段的动作按钮 */
export interface ActionItem {
  label: string;
  task: string;
}

/** sweep_editor 的按学生添加项（stages 为完整 "区-关-次数" 串） */
export interface StudentStages {
  student: string;
  stages: string[];
}

/** 面板字段定义（key 以 __ 开头表示无配置键的动作字段） */
export interface PanelField {
  key?: string;
  type: PanelFieldType;
  label: string;
  help?: string;
  min?: number;
  max?: number;
  coerce?: PanelCoercion;
  options?: OptionItem[] | ShopRow[];
  actions?: ActionItem[];
  sweep_key?: string;
  normal?: boolean;
  student_stages?: StudentStages[];
  levels?: string[];
  level_labels?: string[];
}

export interface PanelGroup {
  title: string;
  fields: PanelField[];
}

export interface Panel {
  id: string;
  name: string;
  page: PanelPage;
  tip?: string;
  groups: PanelGroup[];
}

/** Panels:<dir> topic full 数据（cards 为旧 switch.json 元数据，暂不渲染） */
export interface PanelsData {
  panels: Panel[];
  activity?: { server: string; id: string; revision: string | null };
  couponReceipts?: Record<string, 'success' | 'pending' | 'manual'>;
  couponAndroid?: boolean;
  cards: unknown[];
}

/** ---------- Assets RPC ---------- */

/** 资产计数：-1/0 表示尚未识别 */
export interface AssetCount {
  count: number;
  max?: number;
  time?: number; // epoch 秒
}

export interface AssetPass {
  level?: number;
  [key: string]: unknown;
}

/** Assets:<dir>.get 返回 */
export interface AssetsData {
  ap?: AssetCount | null;
  creditpoints?: AssetCount | null;
  pyroxene?: AssetCount | null;
  tactical_challenge_coin?: AssetCount | null;
  bounty_coin?: AssetCount | null;
  _pass?: AssetPass | null;
  'Keystone-Piece'?: number | null;
  Keystone?: number | null;
}

/** ---------- Meta 更新设置 / 帮助文档 ---------- */

export interface UpdateInfo {
  has_setup_toml: boolean;
  current_version: string;
  upstream: { repository: string; version: string; commit: string } | null;
  repo_url_http?: string;
  get_remote_sha_method?: string;
}

export interface ShaTestResult {
  ok: boolean;
  sha?: string | null;
  elapsed?: number;
  error?: string;
}

export interface HelpLangEntry {
  lang: string;
  files: string[];
  revisions?: Record<string, string>;
}

interface Listener {
  host: string;
  port: number;
}

export interface WebSettings {
  saved: Listener;
  active: Listener | null;
  port_override: boolean;
}

export interface SubMsg {
  t: string;
  o: 'sub';
}
export interface UnsubMsg {
  t: string;
  o: 'unsub';
}
export interface RpcMsg {
  t: string;
  o: 'rpc';
  f: string;
  v?: Record<string, unknown>;
  i: number;
}
export type ClientMsg = SubMsg | UnsubMsg | RpcMsg;
