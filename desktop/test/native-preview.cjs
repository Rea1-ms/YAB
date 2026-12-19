'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

function dialogPixels(report, suffix = '') {
  const pixels = {};
  for (const key of ['body', 'footer', 'button', 'witness']) {
    const field = key + suffix;
    const lines = report.split(/\r?\n/).filter(line => line.startsWith(field + '='));
    assert.equal(lines.length, 1, 'Expected one pixel for ' + field + '\n' + report);
    const value = lines[0].slice(field.length + 1);
    assert.match(value, /^-?\d+$/, 'Malformed pixel ' + lines[0]);
    pixels[key] = Number(value);
    assert.ok(pixels[key] >= 0 && pixels[key] <= 0xffffff,
      'Invalid rendered pixel ' + lines[0] + '\n' + report);
  }
  const { body, footer, button, witness } = pixels;
  validFrame([body, footer]);
  validFrame([button, witness]);
  return { body, footer, button };
}

function validFrame(colors) {
  assert.ok(colors.every(value => Number.isInteger(value) && value >= 0 && value <= 0xffffff)
    && colors.some(value => value !== 0), 'Invalid or blank frame: ' + colors);
}

function checkActivation(report, suffix, themed) {
  const prefix = 'sample' + suffix + '=';
  const attempts = report.split(/\r?\n/).filter(line => line.startsWith(prefix));
  assert.ok(attempts.length > 0 && attempts.length <= 10, report);
  const active = [];
  for (const [i, line] of attempts.entries()) {
    const match = /^(\d+),dialog=(-?\d+),active=(-?\d+),initial=([01]),redraw=(-?\d+)$/.exec(line.slice(prefix.length));
    assert.ok(match && Number(match[1]) === i + 1 && match[2] !== '0', line);
    if (match[2] !== match[3]) continue;
    active.push(i + 1);
    assert.equal(Number(match[4]), Number(themed), 'Unexpected initial theme: ' + line);
    assert.notEqual(Number(match[5]), 0, 'Redraw failed: ' + line);
  }
  assert.equal(active.at(-1), attempts.length, 'No active dialog: ' + report);
  return active;
}

function checkThreadSample(sample, attempts, themed) {
  const rows = attempts.filter(row => row.Prompt === sample.Prompt);
  assert.ok(rows.length > 0 && rows.length <= 10, sample.Prompt);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.Attempt, i + 1);
    assert.equal(row.Thread, sample.Thread);
    if (!row.Ready) continue;
    assert.equal(row.InitiallyThemed, themed, JSON.stringify(row));
    assert.equal(row.Redrawn, true, JSON.stringify(row));
    assert.equal(row.Themed, themed, JSON.stringify(row));
    if (themed && row.Body >= 0 && row.Footer >= 0 && (row.Body || row.Footer)) {
      assert.equal(row.Body, 0x202020);
      assert.equal(row.Footer, 0x202020);
    }
  }
  assert.equal(sample.Ready, true);
  assert.deepEqual(rows.at(-1), sample);
  validFrame([sample.Body, sample.Footer]);
  validFrame([sample.Button, sample.ButtonWitness]);
}

function checkWarning(report, step, themed) {
  const active = checkActivation(report, '-' + step, themed);
  const prefix = 'capture-' + step + '=';
  const captures = report.split(/\r?\n/).filter(line => line.startsWith(prefix));
  assert.equal(captures.length, active.length, 'Missing active warning capture: ' + report);
  const expectedId = [4, 2, 1, 2, 2][step - 1];
  for (const [index, line] of captures.entries()) {
    const fields = line.slice(prefix.length).split(',');
    assert.ok(fields.length === 8 && fields.every(v => /^-?\d+$/.test(v)), line);
    const [attempt, body, footer, button, witness, id, style, theme] = fields.map(Number);
    assert.equal(attempt, active[index], line);
    assert.equal(theme, Number(themed), line);
    const colors = [body, footer, button, witness];
    assert.ok(colors.every(pixel => pixel >= -1 && pixel <= 0xffffff), line);
    if (id > 0) assert.equal(id, expectedId, line);
    if (!themed) continue;
    // A blank surface may be retried. Never let an invalid button hide a
    // painted white body, or an invalid body hide an incorrectly painted button.
    if (body > 0 || footer > 0) {
      if (body >= 0) assert.equal(body, 0x202020, line);
      if (footer >= 0) assert.equal(footer, 0x202020, line);
    }
    if (button >= 0 && (button || witness > 0)) {
      assert.ok(button === 0xffcd60 || button === 0x333333, line);
      if (id <= 0 || style === 0) continue;
      assert.ok([0, 1].includes(style & 15), line);
      assert.equal(button, id === 1 || (style & 15) === 1 ? 0xffcd60 : 0x333333, line);
    }
  }
  const { body, footer, button } = dialogPixels(report, '-' + step);
  const controls = report.split(/\r?\n/).filter(line => line.startsWith('control-' + step + '='));
  assert.equal(controls.length, 1, report);
  const match = /^control-\d+=(\d+),([01])$/.exec(controls[0]);
  assert.ok(match, report);
  const id = Number(match[1]);
  assert.equal(id, expectedId, report);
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
  checkActivation(report, '', theme === 0);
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

module.exports = { checkThreadSample, validFrame, checkWarning, dialogPixels, checkCancel, runPreview };
