import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createServer as createVite } from 'vite';

test('请求边界', async (t) => {
  const loader = await createVite({
    configFile: false,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => loader.close());
  const { request, requestJson } = await loader.ssrLoadModule('/src/shared/api/request.ts');
  const http = createServer((req, res) => {
    if (req.url === '/empty') res.writeHead(204).end();
    else if (req.url === '/error')
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: '字段无效' }));
    else res.writeHead(200, { 'Content-Type': 'application/json' }).write('[');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => {
    http.close();
    http.closeAllConnections();
  });
  const base = 'http://127.0.0.1:' + http.address().port;
  await t.test('无内容的成功响应和失败响应不会混淆', async () => {
    assert.equal(await requestJson(base + '/empty', {}), null);
    await assert.rejects(requestJson(base + '/error', {}), /字段无效/);
  });
  await t.test('读取未完成时也受超时限制', async () => {
    await assert.rejects(
      request(async (signal) => (await fetch(base, { signal })).json(), {
        timeoutMs: 80,
        rpc: 'Meta.get',
      }),
      /Meta.get/,
    );
  });
  await t.test('调用方取消保留原始原因', async () => {
    const cancel = new AbortController();
    const pending = requestJson(base, { signal: cancel.signal });
    const reason = new Error('离开页面');
    cancel.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
  });
});
