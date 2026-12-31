import { tNow } from '../i18n';
import { toast } from '../utils/toast';
import { requestJson } from './request';
import { calendarFeed, couponFeed, diagnostics } from './runtime';
import type {
  AssetsData,
  ConfigArgs,
  ConfigWriteMethod,
  Coupon,
  Feed,
  Region,
  EventItem,
  EventPatch,
  HelpLangEntry,
  LogEntry,
  PushChannel,
  RpcCall,
  ShaTestResult,
  UpdateInfo,
  WebSettings,
} from './types';
import { ws } from './ws';

type UpdatePatch = Partial<Pick<UpdateInfo, 'repo_url_http' | 'get_remote_sha_method'>>;

/** 成功但没有返回数据的调用使用 null，失败时提示并返回 undefined。 */
async function request<Result>(...call: RpcCall): Promise<Result | undefined> {
  try {
    return await ws.rpc<Result>(...call);
  } catch (error) {
    toast('error', tNow()(error instanceof Error ? error.message : String(error)));
    return undefined;
  }
}

export const api = {
  calendar: (region: Region, signal: AbortSignal) =>
    requestJson<Feed>(
      `/api/game-calendar/${region}`,
      { signal, redirect: 'error' },
      undefined,
      calendarFeed,
    ),
  coupons: (signal: AbortSignal) =>
    requestJson<Feed<Coupon>>(
      '/api/game-coupons',
      { signal, redirect: 'error' },
      undefined,
      couponFeed,
    ),
  diagnostics: () =>
    requestJson<LogEntry[]>(
      '/api/diagnostics',
      { cache: 'no-store', redirect: 'error' },
      '无法读取系统日志',
      diagnostics,
    ),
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
    write: (dir: string, method: ConfigWriteMethod, params: ConfigArgs, revision: string) =>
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
    set: (dir: string, item: EventItem, patch: EventPatch) =>
      request<null | { conflict: EventItem[] }>(`EventConfig:${dir}`, 'set_event', {
        func_name: item.func_name,
        revision: item._revision,
        patch,
      }),
    enableAll: (dir: string, enabled: boolean, revisions: Record<string, string>) =>
      request<null | { conflict: EventItem[] }>(`EventConfig:${dir}`, 'enable_all', {
        enabled,
        revisions,
      }),
    refreshAll: (dir: string, revisions: Record<string, string>) =>
      request<null | { conflict: EventItem[] }>(`EventConfig:${dir}`, 'refresh_all', { revisions }),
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
