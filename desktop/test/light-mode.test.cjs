'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { readWindowMode, saveWindowMode } = require('../window-mode.cjs');
const newTestDirectory = require('./output.cjs').testDirectories(['result.json']);
const { serve } = require('./web-test.cjs');

test('close action defaults to asking and persists an explicit choice', async () => {
  const scratch = await newTestDirectory('light-mode-settings-');
  const filename = path.join(scratch, 'desktop-settings.json');
  assert.equal(readWindowMode(filename), '询问');
  saveWindowMode(filename, '开启轻量模式');
  assert.equal(readWindowMode(filename), '开启轻量模式');
  saveWindowMode(filename, '仅关闭窗口');
  assert.equal(readWindowMode(filename), '仅关闭窗口');
  await fs.writeFile(filename, '{"closeAction":"invalid"}');
  assert.throws(() => readWindowMode(filename), /设置不合法/);
});

test('real windows release renderers and restore once while the service keeps running', { timeout: 90000 }, async t => {
  const scratch = await newTestDirectory('light-mode-ui-');
  const env = { ...process.env, PYTHONUTF8: '1', YAB_LIGHT_MODE_TEST_DATA: scratch };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'YAB_CONFIG_DIR', 'YAB_DATA_DIR', 'BAAS_WEBUI_TOKEN']) delete env[key];
  const controller = new AbortController();
  const backend = await serve(scratch, env, AbortSignal.any([t.signal, controller.signal]));
  t.after(async () => {
    controller.abort();
    await backend.closed;
  });
  env.YAB_WEB_URL = await backend.ready;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [path.join(__dirname, 'light-mode-render.cjs')],
      { env, windowsHide: true });
    let logs = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8'); stream.on('data', text => { logs += text; });
    }
    const watchdog = setTimeout(() => { child.kill(); reject(new Error('轻量模式检查超时：' + logs)); }, 75000);
    child.once('error', error => { clearTimeout(watchdog); reject(error); });
    child.once('exit', code => { clearTimeout(watchdog); resolve({ code, logs }); });
  });
  assert.equal(result.code, 0, result.logs + backend.logs());
  assert.doesNotMatch(result.logs, /No handler registered/);
  assert.match(result.logs, /LIGHT_MODE_OK/);
});
