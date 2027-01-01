import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validatePlugin } from '../src/features/plugins/responses.ts';
test('插件目录和设置在渲染前检查，错误不包含凭据', async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL('../../server/plugins/bundled/baas.auto-push/plugin.json', import.meta.url),
      'utf8',
    ),
  );
  const item = { ...manifest, enabled: true, source: 'builtin', trusted: true, state: 'available' };
  const catalog = { plugins: [item], errors: [] };
  validatePlugin('catalog', catalog);
  item.settings_schema = { type: 'array', minItems: 1e8 };
  assert.throws(() => validatePlugin('catalog', catalog), /catalog/);
  assert.throws(
    () => validatePlugin('save', { revision: 'bad', values: { password: 'private-value' } }),
    { message: '插件接口响应格式错误：save' },
  );
  assert.throws(() => validatePlugin('jobs', [{}]), /jobs/);
});
