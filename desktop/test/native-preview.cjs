'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

function dialogPixels(report, suffix = '') {
  const pixels = {};
  for (const key of ['body', 'footer', 'button']) {
    const field = key + suffix;
    const lines = report.split(/\r?\n/).filter(line => line.startsWith(field + '='));
    assert.equal(lines.length, 1, 'Expected one pixel for ' + field + '\n' + report);
    const value = lines[0].slice(field.length + 1);
    assert.match(value, /^-?\d+$/, 'Malformed pixel ' + lines[0]);
    pixels[key] = Number(value);
    assert.ok(pixels[key] >= 0 && pixels[key] <= 0xffffff,
      'Invalid rendered pixel ' + lines[0] + '\n' + report);
  }
  return pixels;
}

function checkCancel(report, theme, status) {
  assert.equal(status, 1, 'Yes exits with the native user-cancel result.\n' + report);
  assert.match(report, /prompt=你确实要退出 YAB cancel test 安装程序吗？/);
  assert.match(report, /resumed=1\r?\npage=Keep this page/);
  assert.match(report, /close-prompt=1\r?\nexit=1/);
  const pixels = dialogPixels(report);
  assert.match(report, new RegExp('^themed=' + Number(theme === 0) + '$', 'm'));
  if (theme === 0) {
    assert.equal(pixels.body, 0x202020, 'The actual native dialog body uses the dark canvas.');
    assert.equal(pixels.footer, 0x202020, 'The native button footer must also be dark.');
    assert.equal(pixels.button, 0xffcd60, 'Reuse the wizard button renderer.');
  } else {
    assert.notEqual(pixels.body, 0x202020, 'Keep the standard light dialog appearance.');
  }
  return pixels;
}

// Own only this child. Observe spawn errors before invoking a synchronous probe,
// and wait for the OS to release the child even when the probe itself throws.
async function runPreview(executable, args, probe) {
  const child = spawn(executable, args, { windowsHide: true, stdio: 'ignore', timeout: 35000 });
  const finished = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', error => resolve({ error }));
  });
  try {
    if (child.pid) await probe(child.pid);
    const result = await finished;
    if (result.error) throw result.error;
    assert.deepEqual(result, { code: 0, signal: null }, executable);
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await finished;
  }
}

module.exports = { dialogPixels, checkCancel, runPreview };
