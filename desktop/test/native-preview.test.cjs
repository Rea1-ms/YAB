'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCancel, dialogPixels, runPreview } = require('./native-preview.cjs');

const dark = [
  'themed=1', 'prompt=你确实要退出 YAB cancel test 安装程序吗？',
  'body=2105376', 'footer=2105376', 'button=16764256',
  'resumed=1', 'page=Keep this page', 'close-prompt=1', 'exit=1',
].join('\r\n');
const light = dark.replace('themed=1', 'themed=0').replace('body=2105376', 'body=16777215')
  .replace('footer=2105376', 'footer=15790320');

test('native cancel checks real return values, navigation and both palettes', () => {
  assert.deepEqual(checkCancel(dark, 0, 1), { body: 0x202020, footer: 0x202020, button: 0xffcd60 });
  assert.equal(checkCancel(light, 1, 1).body, 0xffffff);
  assert.throws(() => checkCancel(light, 0, 1), /themed/);
  assert.throws(() => checkCancel(dark, 0, 0), /user-cancel/);
  assert.throws(() => checkCancel(dark.replace('resumed=1', 'resumed=0'), 0, 1), /resumed/);
  assert.throws(() => checkCancel(dark.replace('exit=1', 'exit=0'), 0, 1), /exit/);
});

test('negative, missing, malformed and duplicate samples fail with the field name', () => {
  for (const field of ['body', 'footer', 'button']) {
    for (const value of ['-1', '-2', '16777216', '1x', '']) {
      const report = light.replace(new RegExp(field + '=\\d+'), field + '=' + value);
      assert.throws(() => checkCancel(report, 1, 1), new RegExp('pixel ' + field + '='));
    }
    assert.throws(() => dialogPixels(dark.replace(field, 'absent')), /Expected one pixel/);
    assert.throws(() => dialogPixels(dark + '\n' + field + '=2'), /Expected one pixel/);
  }
  assert.throws(() => dialogPixels('body-1=1\nfooter-1=-1\nbutton-1=1', '-1'), /footer-1=-1/);
});

test('failed probes reap their own preview immediately and preserve the error', async () => {
  for (const kind of ['worker', 'folder']) {
    let pid;
    const failure = new Error(kind);
    const start = Date.now();
    await assert.rejects(runPreview(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], id => {
      pid = id;
      throw failure;
    }), error => error === failure);
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.ok(Date.now() - start < 10000);
  }
  await runPreview(process.execPath, ['-e', 'process.exit(0)'], () => {});
  await assert.rejects(runPreview(process.execPath, ['-e', 'process.exit(17)'], () => {}), { code: 'ERR_ASSERTION' });
  await assert.rejects(runPreview(process.execPath + '.missing', [], () => assert.fail()), { code: 'ENOENT' });
});
