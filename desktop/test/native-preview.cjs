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
  validFrame(Object.values(pixels));
  return pixels;
}

function validFrame(colors) {
  assert.ok(colors.every(value => Number.isInteger(value) && value >= 0 && value <= 0xffffff)
    && colors.some(value => value !== 0), 'Invalid or blank frame: ' + colors);
}

function checkWarning(report, step, themed) {
  const { body, footer, button } = dialogPixels(report, '-' + step);
  const controls = report.split(/\r?\n/).filter(line => line.startsWith('control-' + step + '='));
  assert.equal(controls.length, 1, report);
  const match = /^control-\d+=(\d+),([01])$/.exec(controls[0]);
  assert.ok(match, report);
  const id = Number(match[1]);
  assert.equal(id, [4, 2, 1, 2, 2][step - 1], report);
  assert.match(report, new RegExp('^themed-' + step + '=' + Number(themed) + '$', 'm'), report);
  if (themed) {
    assert.equal(body, 0x202020);
    assert.equal(footer, 0x202020);
    assert.equal(button, id === 1 || match[2] === '1' ? 0xffcd60 : 0x333333, report);
  }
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

module.exports = { validFrame, checkWarning, dialogPixels, checkCancel, runPreview };
