const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { connectStream, journal, describeFailure } = require('../diagnostics.cjs');

test('per-child streams buffer split unicode and credentials, flush once', () => {
  const lines = [];
  for (let i = 0; i < 2; i++) {
    const input = new PassThrough();
    const flush = connectStream(input, line => lines.push(line));
    for (const byte of Buffer.from('启动 password=FAKE_MARK\r\n尾行')) input.write(Buffer.from([byte]));
    flush();
    flush();
  }
  assert.equal(lines.length, 4);
  assert.match(lines[0], /启动/);
  assert.equal(lines[3], '尾行');
  assert.doesNotMatch(lines.join(''), /MARK/);
});

test('desktop journal rotates only owned files and tolerates failures', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const write = journal(base, 'FAKE_MARK', 240);
  for (let i = 0; i < 50; i++) write(2, i + ' FAKE_MARK token=OTHER_MARK');
  const dir = path.join(base, 'logs');
  assert.equal(fs.readdirSync(dir).length, 5);
  for (const file of fs.readdirSync(dir)) {
    const content = fs.readFileSync(path.join(dir, file));
    assert.ok(content.length <= 240);
    assert.doesNotMatch(content.toString(), /MARK/);
    if (file === 'yab-desktop.jsonl') assert.match(content.toString(), /49 /);
  }
  journal(path.join(dir, 'yab-desktop.jsonl'))(3, 'denied');
});

test('failed recovery, rejection and multiline stream output omit private fields', () => {
  const { BackendRecovery } = require('../backend-recovery.cjs');
  const recovery = new BackendRecovery({});
  recovery.report('reason api_key=PRIVATE_MARK');
  assert.doesNotMatch(JSON.stringify(recovery.snapshot()), /PRIVATE_MARK/);
  assert.match(describeFailure(new TypeError('PRIVATE_MARK')), /TypeError/);
  assert.doesNotMatch(describeFailure(new Error('PRIVATE_MARK')), /PRIVATE_MARK/);
  assert.doesNotMatch(describeFailure('PRIVATE_MARK'), /PRIVATE_MARK/);
  const lines = [], input = new PassThrough();
  const finish = connectStream(input, line => lines.push(line), 'PRIVATE_MARK');
  input.write('正常 Telegram\nAuthoriz');
  input.write('ation: Bearer\n\nSECOND_MARK\nPRIVATE');
  input.write('_MARK\n' + 'A'.repeat(70000));
  input.write('OTHER_MARK\nend');
  finish();
  assert.doesNotMatch(lines.join(''), /MARK/);
  assert.equal(lines[0], '正常 Telegram');
  assert.equal(lines.at(-1), 'end');
});
