'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkThreadSample, checkCancel, checkWarning, validFrame, dialogPixels, runPreview } = require('./native-preview.cjs');

const dark = [
  'sample=1,dialog=3,active=3,initial=1,redraw=1', 'witness=10', 'themed=1', 'prompt=你确实要退出 YAB cancel test 安装程序吗？',
  'body=2105376', 'footer=2105376', 'button=16764256',
  'resumed=1', 'page=Keep this page', 'close-prompt=1', 'exit=1',
].join('\r\n');
const light = dark.replace('initial=1', 'initial=0').replace('themed=1', 'themed=0').replace('body=2105376', 'body=16777215')
  .replace('footer=2105376', 'footer=15790320');

test('native cancel checks real return values, navigation and both palettes', () => {
  assert.deepEqual(checkCancel(dark, 0, 1), { body: 0x202020, footer: 0x202020, button: 0xffcd60 });
  assert.equal(checkCancel(light, 1, 1).body, 0xffffff);
  assert.throws(() => checkCancel(light, 0, 1), /initial theme/);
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

test('rejects missing, negative and blank captures while allowing a black pixel', () => {
  const report = 'sample=1,dialog=3,active=3,initial=0,redraw=1\nwitness=12\nprompt=你确实要退出 YAB cancel test 安装程序吗？\nresumed=1\npage=Keep this page\nclose-prompt=1\nexit=1\nthemed=0\n';
  const light = report + 'body=0\nfooter=15500000\nbutton=16777215';
  checkCancel(light, 1, 1);
  checkCancel(report.replace('initial=0', 'initial=1').replace('themed=0', 'themed=1') +
    'body=2105376\nfooter=2105376\nbutton=' + 0xffcd60, 0, 1);
  for (const sample of ['', 'body=0\nfooter=0\nbutton=0', 'body=0\nfooter=0\nbutton=16764256', 'body=-1\nfooter=0\nbutton=1']) {
    assert.throws(() => checkCancel(report + sample, 1, 1));
  }
  checkCancel(light.replace('button=16777215', 'button=0'), 1, 1);
  assert.throws(() => checkCancel(light.replace('button=16777215', 'button=0').replace('witness=12', 'witness=0'), 1, 1));
  assert.throws(() => checkCancel(light, 1, 0));
  assert.throws(() => validFrame([0, 0]));
  assert.throws(() => validFrame([0, -1]));
  validFrame([0, 1]);
});

test('worker retries preserve the first ready theme and redraw, including invalid captures', () => {
  const row = { Prompt: 'init', Attempt: 1, Ready: true, Thread: 21, InitiallyThemed: true, Redrawn: true,
    Themed: true, Body: 0x202020, Footer: 0x202020, Button: 0, ButtonWitness: 1 };
  const last = { ...row, Attempt: 2 };
  checkThreadSample(last, [{ ...row, Ready: false, InitiallyThemed: false }, last], true);
  checkThreadSample(last, [{ ...row, Body: -1 }, last], true);
  for (const invalid of [{ InitiallyThemed: false }, { Redrawn: false }, { Themed: false }, { Body: 0xffffff }]) {
    assert.throws(() => checkThreadSample(last, [{ ...row, ...invalid }, last], true));
  }
  for (const invalid of [{ Body: 0, Footer: 0 }, { ButtonWitness: 0 }, { Footer: -1 }, { Ready: false }]) {
    const sample = { ...row, ...invalid };
    assert.throws(() => checkThreadSample(sample, [sample], true));
  }
});

test('checks the actual warning control and default style in every palette', () => {
  for (const palette of ['dark', 'light', 'contrast']) {
    for (const [i, id] of [4, 2, 1, 2, 2].entries()) {
      for (const style of [0, 1]) {
        const n = i + 1;
        const dark = palette === 'dark';
        const color = id === 1 || style === 1 ? 0xffcd60 : 0x333333;
        const canvas = dark ? 0x202020 : 0xffffff;
        const capture = 'capture-' + n + '=1,' + [canvas, canvas, color, 9, id, 16 + style, Number(dark)].join(',');
        const report = ['control-' + n + '=' + id + ',' + style, 'themed-' + n + '=' + Number(dark),
          capture,
          'body-' + n + '=' + (dark ? 0x202020 : 0xffffff), 'footer-' + n + '=' + (dark ? 0x202020 : 0xffffff),
          'sample-' + n + '=1,dialog=6,active=6,initial=' + Number(dark) + ',redraw=1',
          'witness-' + n + '=9', 'button-' + n + '=' + color].join('\n');
        checkWarning(report, n, dark);
        const retry = report.replace('=1,dialog=', '=2,dialog=').replace(capture, capture.replace('=1,', '=2,'));
        const first = 'sample-' + n + '=1,dialog=6,active=6,initial=' + Number(!dark) + ',redraw=1\n';
        assert.throws(() => checkWarning(first + retry, n, dark), /initial theme/);
        assert.throws(() => checkWarning(report.replace('redraw=1', 'redraw=0'), n, dark), /Redraw failed/);
        checkWarning(first.replace('active=6', 'active=0') + retry, n, dark);
        const ready = first.replace('initial=' + Number(!dark), 'initial=' + Number(dark));
        const mixed = pixels => ready + 'capture-' + n + '=1,' +
          [...pixels, id, 16 + style, Number(dark)].join(',') + '\n' + retry;
        checkWarning(mixed([canvas, canvas, -1, -1]), n, dark);
        checkWarning(mixed([-1, -1, color, 9]), n, dark);
        checkWarning(mixed([0, 0, color, 9]), n, dark);
        assert.throws(() => checkWarning(ready + retry, n, dark), /Missing active/);
        if (dark) {
          for (const [buttonId, rawStyle] of [[id, 0], [0, 16 + style], [0, 0]]) {
            const pending = pixel => ready + 'capture-' + n + '=1,' +
              [canvas, canvas, pixel, 9, buttonId, rawStyle, 1].join(',') + '\n' + retry;
            checkWarning(pending(color), n, dark);
            assert.throws(() => checkWarning(pending(0xffffff), n, dark), /capture-/);
          }
          assert.throws(() => checkWarning(mixed([0xffffff, 0xf0f0f0, -1, -1]), n, dark), /capture-/);
          assert.throws(() => checkWarning(mixed([-1, -1, 1, 9]), n, dark), /capture-/);
        }
        assert.throws(() => checkWarning(report.replace('=' + id + ',', '=9,'), n, dark));
        if (dark) assert.throws(() => checkWarning(report.replace('=' + color, '=1'), n, dark));
      }
    }
  }
});
