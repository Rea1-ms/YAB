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
    const raw = fs.readFileSync(path.join(dir, file));
    const content = file.endsWith('.gz') ? require('node:zlib').gunzipSync(raw) : raw;
    assert.ok(content.length <= 240);
    assert.doesNotMatch(content.toString(), /MARK/);
    if (file === 'yab-desktop.jsonl') assert.match(content.toString(), /49 /);
  }
  assert.equal(fs.readdirSync(dir).filter(file => file.endsWith('.gz')).length, 4);
  journal(path.join(dir, 'yab-desktop.jsonl'))(3, 'denied');
});

test('daily rotation preserves the old log and exposes repeated failures without leaking secrets', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const file = path.join(base, 'logs/yab-desktop.jsonl');
  journal(base)(1, 'yesterday');
  const old = new Date(Date.now() - 86400000);
  fs.utimesSync(file, old, old);
  const write = journal(base, 'PRIVATE_MARK');
  for (let i = 0; i < 120; i++) write(3, 'failed PRIVATE_MARK', 'stderr');
  write(1, 'recovered', 'stdout');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /日志重复异常.*100/);
  assert.equal(text.match(/failed/g).length, 99);
  assert.match(text, /recovered/);
  assert.doesNotMatch(text, /PRIVATE_MARK|yesterday/);
  assert.ok(Math.abs(fs.statSync(path.join(base, 'logs/yab-desktop.1.jsonl.gz')).mtimeMs - old.getTime()) < 1000);
  const previous = fs.readFileSync(path.join(base, 'logs/yab-desktop.1.jsonl.gz'));
  assert.match(require('node:zlib').gunzipSync(previous).toString(), /yesterday/);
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

test('quoted, folded and long fields stay private across chunks without hiding the other stream', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const write = journal(base);
  for (const size of [1, 300, 100000]) {
    const stdout = new PassThrough(), stderr = new PassThrough();
    const lines = [];
    const stop = connectStream(stderr, s => { lines.push(s); write(3, s, 'stderr'); });
    const finish = connectStream(stdout, s => write(1, s, 'stdout'));
    stderr.write('Authorization: Bearer\n');
    stdout.write('visible json telegram\n');
    const bytes = Buffer.from('MOCK-SPLIT\npassword="\nMOCK-QUOTED"\npass\x1b[31mword:\n\nMOCK-COLOR\n'
      + 'password=' + ' '.repeat(66000) + '\nMOCK-LONG\ntoken=abc=\n  MOCK-FOLD\n中文正常\n'
      + 'p\nass\nword\n:\nMOCK-RECORD\npass\nword=MOCK-END');
    for (let i = 0; i < bytes.length; i += size) stderr.write(bytes.subarray(i, i + size));
    stop(); finish();
    assert.doesNotMatch(lines.join(''), /MOCK-/);
    assert.ok(lines.includes('中文正常'));
  }
  const content = fs.readFileSync(path.join(base, 'logs', 'yab-desktop.jsonl'), 'utf8');
  assert.equal(content.match(/visible json telegram/g).length, 3);
  assert.doesNotMatch(content, /MOCK-/);
});

test('stream labels, block values and registered fragments never reach either journal stream', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const secret = 'ZXcvY78A', write = journal(base, secret);
  for (const size of [1, 5, 100]) {
    const input = new PassThrough(), other = new PassThrough();
    const lines = [];
    const end = connectStream(input, s => { lines.push(s); write(3, s, 'stderr'); }, secret);
    const done = connectStream(other, s => write(1, s, 'stdout'), secret);
    const send = text => {
      const data = Buffer.from(text);
      for (let i = 0; i < data.length; i += size) input.write(data.subarray(i, i + size));
    };
    for (const label of ['密码', '令牌', '密钥', '凭据', '口令']) {
      send(label[0] + '\n');
      other.write('telegram json\n');
      send(label[1] + ':FAKE-CN\n');
    }
    for (let i = 1; i < secret.length; i++) {
      send('raw ' + secret.slice(0, i) + '\n\n' + secret.slice(i) + '\n');
      send('Authorization: Bearer ' + secret.slice(0, i) + '\n' + secret.slice(i) + '\n');
    }
    send('Z\n' + secret.slice(1) + '\n');
    assert.deepEqual(lines.slice(-2), ['Z', '[***]']);
    const marked = '99:bb-77=', splitStream = new PassThrough(), output = [];
    const flush = connectStream(splitStream, line => output.push(line), marked);
    for (let i = 1; i < marked.length; i++) {
      splitStream.write('raw ' + marked.slice(0, i) + '\n' + marked.slice(i) + '\n');
      assert.deepEqual(output.slice(-2), ['raw [***]', '[***]']);
    }
    flush();
    send('Authorization: Bearer part\n\nX900\nAuthorization: Bearer part\nSMTP\n');
    assert.ok(lines.includes('SMTP'));
    assert.ok(!lines.includes('X900'));
    send('token: |\n\nFAKE-BLOCK\nhealthy\ntoken: >-\nFAKE-END');
    done(); end();
    assert.doesNotMatch(lines.join(''), /FAKE-|ZXcv|Y78A/);
    assert.ok(lines.includes('healthy'));
    assert.equal(lines.at(-1), '[***]');
  }
  const file = fs.readFileSync(path.join(base, 'logs/yab-desktop.jsonl'), 'utf8');
  assert.doesNotMatch(file, /FAKE-|ZXcv|Y78A/);
  assert.equal(file.match(/telegram json/g).length, 15);
});

test('registered values at arbitrary boundaries and multiple auth continuations', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const secret = 'ZXcvY78A', write = journal(base, secret);
  const first = new PassThrough(), second = new PassThrough(), got = [], expected = [];
  const finish = connectStream(first, line => { got.push(line); write(3, line, 'stderr'); }, secret);
  const done = connectStream(second, line => write(1, line, 'stdout'), secret);
  function send(line) {
    for (const byte of Buffer.from(line)) first.write(Buffer.from([byte]));
  }
  for (const [left, right] of [['raw [', ']'], ['raw /', '/'], ['prefix', 'suffix'], ['中文', '正文']]) {
    for (let i = 1; i < secret.length; i++) {
      send(left + secret.slice(0, i) + '\n\n');
      second.write('telegram json\n');
      send(secret.slice(i) + right + '\n');
      expected.push(left + '[***]', '[***]' + right);
    }
  }
  send('Authorization: Bearer HEAD9\nTAIL7\n\nEND8\nhealthy telegram json\nevent2\nraw [ZX\ncv\nY7\n8A]');
  expected.push('[***]', '[***]', '[***]', 'healthy telegram json', 'event2',
    'raw [[***]', '[***]', '[***]', '[***]]');
  done(); finish();
  assert.deepEqual(got, expected);
  const file = fs.readFileSync(path.join(base, 'logs/yab-desktop.jsonl'), 'utf8').trim();
  const rows = file.split('\n').map(line => JSON.parse(line).m);
  assert.deepEqual(rows.filter(m => m.startsWith('[stderr]')), expected.map(m => '[stderr] ' + m));
  assert.equal(rows.filter(m => m === '[stdout] telegram json').length, 28);
  const text = new PassThrough(), normal = [];
  const close = connectStream(text, m => normal.push(m), 'fix-demo-9');
  text.write('suffix\n-demo-9]\nAuthorization: Bearer HEAD9\n' + 'PART7\n'.repeat(8) + 'event2');
  close();
  assert.deepEqual(normal, ['suffix', '[***]]', ...Array(9).fill('[***]'), 'event2']);
});

test('combine registered ranges, field cutoffs and continuations at first receipt', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const { redact } = require('../diagnostics.cjs');
  const original = process.env.BAAS_WEBUI_TOKEN;
  t.after(() => {
    if (original === undefined) delete process.env.BAAS_WEBUI_TOKEN;
    else process.env.BAAS_WEBUI_TOKEN = original;
  });
  const main = 'Lm6pqR7Q';
  const base = await require('./output.cjs').testDirectories([])('journal-');
  const expected = [], received = [];
  for (const overlap of [1, 3, 6]) {
    const neighbor = main.slice(-overlap) + 'Bx93';
    for (const [first, second] of [[main, ''], [main, neighbor], [neighbor, main]]) {
      process.env.BAAS_WEBUI_TOKEN = second;
      const input = new PassThrough(), other = new PassThrough();
      const write = journal(base, first);
      const close = connectStream(input, m => { received.push(m); write(3, m, 'stderr'); }, first);
      const finish = connectStream(other, m => write(1, m, 'stdout'), first);
      function send(text, clean) {
        for (const byte of Buffer.from(text)) input.write(Buffer.from([byte]));
        expected.push(clean);
      }
      send(main + '\n', '[***]');
      if (second) {
        send(main + 'Bx93\n', '[***]');
        assert.equal(redact(main + 'Bx93', first), '[***]');
      }
      for (let i = 1; i < main.length; i++) {
        send(main.slice(0, i) + '\n', i === 1 ? 'L' : '[***]');
        other.write('正常 telegram json\n');
        send(main.slice(i) + ' 后缀 password=x\n', '[***] 后缀 [***]');
        send('密码=x ' + main.slice(0, i) + '\n', '[***]');
        send(main.slice(i) + ' 正常\n', '[***] 正常');
      }
      send('普通 ' + main + ' password=x', '普通 [***] [***]');
      finish(); close();
    }
  }
  assert.deepEqual(received, expected);
  const rows = fs.readFileSync(path.join(base, 'logs/yab-desktop.jsonl'), 'utf8').trim()
    .split('\n').map(line => JSON.parse(line).m);
  assert.deepEqual(rows.filter(m => m.startsWith('[stderr]')), expected.map(m => '[stderr] ' + m));
  assert.equal(rows.filter(m => m === '[stdout] 正常 telegram json').length, 63);
});
