import type { Coupon, Feed, Region } from './game';
import { tNow } from './i18n';
import { toast } from './toast';
import type {
  AssetsData,
  ConfigArgs,
  EventItem,
  HelpLangEntry,
  LogEntry,
  PushChannel,
  ShaTestResult,
  UpdateInfo,
  WebSettings,
} from './types';
import { ws } from './ws';

type EventPatch = Partial<Omit<EventItem, 'func_name'>>;
type UpdatePatch = Partial<Pick<UpdateInfo, 'repo_url_http' | 'get_remote_sha_method'>>;

/** 成功但没有返回数据的调用使用 null，失败时提示并返回 undefined。 */
async function request<Result>(
  topic: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<Result | undefined> {
  try {
    return await ws.rpc<Result>(topic, method, params, timeoutMs);
  } catch (error) {
    toast('error', tNow()(error instanceof Error ? error.message : String(error)));
    return undefined;
  }
}

async function gameFeed<T>(url: string, signal: AbortSignal): Promise<Feed<T>> {
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok) throw new Error(response.statusText);
  return response.json();
}

export const api = {
  calendar: (region: Region, signal: AbortSignal): Promise<Feed> =>
    gameFeed(`/api/game-calendar/${region}`, signal),
  coupons: (signal: AbortSignal): Promise<Feed<Coupon>> => gameFeed('/api/game-coupons', signal),
  async diagnostics(): Promise<LogEntry[]> {
    const response = await fetch('/api/diagnostics', { cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new Error('无法读取系统日志');
    return response.json();
  },
  profiles: {
    create: (name: string) => request<null>('ConfigScan', 'add', { name }),
    remove: (dir: string) => request<null>('ConfigScan', 'delete', { name: dir }),
  },
  markCoupon: (dir: string, code: string, redeemed: boolean) =>
    request<null>(`Panels:${dir}`, 'mark_coupon', { code, redeemed }),
  tasks: {
    start: (dir: string) => request<null>(`State:${dir}`, 'start'),
    stop: (dir: string) => request<null>(`State:${dir}`, 'stop'),
    run: (dir: string, task: string) => request<null>(`State:${dir}`, 'run_task', { task }),
  },
  config: {
    write: (dir: string, method: string, params: ConfigArgs, revision: string) =>
      request<{ type: 'ack' | 'conflict'; snapshot: ConfigArgs }>(`ConfigArg:${dir}`, method, {
        ...params,
        revision,
      }),
    testPush: (dir: string, channel: PushChannel) =>
      request<{ success: boolean; message: string }>(
        `ConfigArg:${dir}`,
        'push_test',
        { channel },
        60000,
      ),
  },
  schedule: {
    set: (dir: string, task: string, patch: EventPatch) =>
      request<null>(`EventConfig:${dir}`, 'set_event', { func_name: task, patch }),
    enableAll: (dir: string, enabled: boolean) =>
      request<null>(`EventConfig:${dir}`, 'enable_all', { enabled }),
    refreshAll: (dir: string) => request<null>(`EventConfig:${dir}`, 'refresh_all'),
  },
  devices: {
    list: () => request<string[]>('Meta', 'autosearch_adb'),
    connect: (host: string, port: string) =>
      request<{ serial: string }>('Meta', 'connect_adb', { host, port }),
  },
  web: {
    // 侧栏也会读取，失败时由网页设置页提供重试入口。
    get: () => ws.rpc<WebSettings>('Meta', 'webui_get'),
    save: (host: string, port: number) =>
      request<WebSettings>('Meta', 'webui_save', { host, port }),
  },
  update: {
    get: () => request<UpdateInfo>('Meta', 'update_get'),
    save: (patch: UpdatePatch) => request<UpdateInfo>('Meta', 'update_save', { patch }),
    testSha: (url: string) => request<ShaTestResult>('Meta', 'sha_test', { repo_url_http: url }),
  },
  help: {
    list: () => request<HelpLangEntry[]>('Meta', 'help_list'),
    open: (lang: string, name: string) =>
      request<{ html: string }>('Meta', 'help_content', { lang, name }),
  },
  assets: {
    // 轮询由页面静默处理连接错误，避免连续弹提示。
    get: (dir: string) => ws.rpc<AssetsData>(`Assets:${dir}`, 'get'),
  },
};
