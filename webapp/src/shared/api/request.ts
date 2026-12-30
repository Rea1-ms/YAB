import { tNow } from '../i18n';

interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal | null;
  rpc?: string;
}

/** 两种传输共用截止时间，涵盖等待回执和读取响应体。调用方取消时保留原始原因。 */
export async function request<T>(
  send: (signal: AbortSignal) => Promise<T>,
  { timeoutMs = 15000, signal, rpc }: RequestOptions = {},
): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    const t = tNow();
    const message = rpc ? t('RPC 超时：{0}').replace('{0}', () => rpc) : t('超时');
    controller.abort(new Error(message));
  }, timeoutMs);
  try {
    return await send(controller.signal);
  } catch (error) {
    // fetch 在读取响应体期间取消可能只抛出 AbortError。
    controller.signal.throwIfAborted();
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export function requestJson<T>(
  url: string,
  init: RequestInit,
  failureMessage?: string,
  validate?: (value: unknown) => asserts value is T,
): Promise<T> {
  return request<T>(
    async (signal) => {
      const response = await fetch(url, { ...init, signal });
      if (!response.ok) {
        if (failureMessage) throw new Error(failureMessage);
        const body = await response.json().catch((error) => {
          if (!(error instanceof SyntaxError)) throw error;
        });
        throw new Error(body?.error || response.statusText || `HTTP ${response.status}`);
      }
      let value;
      try {
        value = response.status === 204 ? null : await response.json();
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error('后端响应不是有效的 JSON');
        throw error;
      }
      validate?.(value);
      return value;
    },
    { signal: init.signal },
  );
}
