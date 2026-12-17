'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const newTestDirectory = require('./output.cjs').testDirectories(['result.json']);
const { prepareBuildInput } = require('../build-inputs.cjs');

test('notification form migrates, saves, tests and removes channels over real WebSocket', { timeout: 110000 }, async () => {
  const scratch = await newTestDirectory('onepush-ui-');
  const frontend = await prepareBuildInput('frontend');
  const env = { ...process.env, YAB_PUSH_TEST_DATA: scratch, YAB_PUSH_TEST_FRONTEND: frontend };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(require('electron'), [path.join(__dirname, 'push-settings-render.cjs')],
      { env, windowsHide: true });
    let logs = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { logs += text.toString(); });
    const watchdog = setTimeout(() => { child.kill(); reject(new Error('Notification UI timed out: ' + logs)); }, 100000);
    child.once('error', error => { clearTimeout(watchdog); reject(error); });
    child.once('exit', code => { clearTimeout(watchdog); resolve({ code, logs }); });
  });
  assert.equal(result.code, 0, result.logs);
  assert.doesNotMatch(result.logs, /No handler registered|Error occurred in handler|UnhandledPromiseRejection|Uncaught Exception/i);
  assert.match(result.logs, /PUSH_SETTINGS_OK/);
});
