'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');

// Run the real helpers under a disposable project root. Neither automatic
// pruning nor explicit clean may see output belonging to the developer.
function fixture(t) {
  const cache = path.resolve(__dirname, '../../.cache');
  fs.mkdirSync(cache, { recursive: true });
  assert.ok(fs.lstatSync(cache).isDirectory());
  const root = fs.mkdtempSync(path.join(cache, 'output-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'desktop/test');
  fs.mkdirSync(source, { recursive: true });
  for (const name of ['output.cjs', 'test-scratch.cjs', '../cache-root.cjs', '../diagnostics.cjs']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(source, name));
  }
  fs.writeFileSync(path.join(root, 'probe.cjs'), `
    const fs = require('node:fs');
    const path = require('node:path');
    const test = require('node:test');
    const temporary = require('./desktop/test/output.cjs').testDirectories(['*.png', '*/*.png']);
    test('successful case', async () => {
      const dir = await temporary('pass-');
      fs.writeFileSync(path.join(dir, 'success.png'), 'success');
    });
    test('second case', async () => {
      const dir = await temporary('second-');
      fs.writeFileSync(path.join(dir, 'profile.json'), 'private data');
      fs.mkdirSync(path.join(dir, 'dark'));
      fs.writeFileSync(path.join(dir, 'dark', 'failure.png'), 'screenshot');
      fs.symlinkSync(path.resolve('outside'), path.join(dir, 'linked'), 'junction');
      if (process.env.FAIL) throw new Error('private data');
    });
  `);
  fs.mkdirSync(path.join(root, 'outside'));
  const sentinel = path.join(root, 'outside', 'sentinel.png');
  fs.writeFileSync(sentinel, 'untouched');
  const env = { ...process.env };
  for (const key of ['YAB_KEEP_TEST_SCRATCH', 'YAB_TEST_RUN_ID', 'NODE_TEST_CONTEXT', 'FAIL']) delete env[key];
  const tests = path.join(root, '.cache/tests');
  const files = kind => fs.readdirSync(path.join(tests, kind), { recursive: true });
  const run = (overrides = {}, args = ['--test', 'probe.cjs']) => {
    const result = spawnSync(process.execPath, args, {
      cwd: root, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, overrides.FAIL ? 1 : 0, result.stdout + result.stderr);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'untouched');
  };
  const { manageTests } = require(path.join(source, 'test-scratch.cjs'));
  return { manageTests, run, files, tests, root, env, sentinel };
}

test('standalone node --test removes successful cases and retains only failed reports', async t => {
  const { run, manageTests, files, tests } = fixture(t);
  run();
  assert.deepEqual(files('running'), []);
  assert.equal((await manageTests('status')).failures.count, 0);
  run({ FAIL: '1' });
  assert.deepEqual(files('running'), []);
  const reports = files('failures');
  assert.ok(reports.some(file => file.endsWith(path.join('dark', 'failure.png'))));
  assert.ok(!reports.some(file => /success|profile|linked|sentinel/.test(file)));
  const log = fs.readFileSync(path.join(tests, 'failures', reports.find(file => file.endsWith('failure.json'))), 'utf8');
  assert.match(log, /probe\.cjs:\d+/);
  assert.doesNotMatch(log, /private data|pass-/);
  assert.ok((await manageTests('status')).failures.bytes > 0);
});

test('failure history counts a shared invocation once and expires after seven days', async t => {
  const { run, manageTests, files, tests } = fixture(t);
  const fail = { FAIL: '1' };
  run(fail);
  const oldest = files('failures').find(file => file.endsWith('failure.json'));
  run(fail);
  run(fail);
  const last = { ...fail, YAB_TEST_RUN_ID: randomUUID() };
  run(last);
  run(last);
  assert.equal((await manageTests('status')).failures.count, 3);
  const reports = files('failures');
  assert.ok(!reports.includes(oldest));
  assert.equal(reports.filter(file => file.endsWith('failure.png')).length, 4);
  const expired = new Date(Date.now() - 8 * 86400000);
  for (const file of reports.filter(file => file.endsWith('.yab-desktop-test.json'))) {
    fs.utimesSync(path.join(tests, 'failures', file), expired, expired);
  }
  assert.equal((await manageTests('prune')).failures.count, 0);
  assert.deepEqual(files('failures'), []);
});

test('clean skips explicit debug output, unowned directories and junctions', async t => {
  const { run, manageTests, files, tests, root, sentinel } = fixture(t);
  run({ YAB_KEEP_TEST_SCRATCH: '1' });
  run({ FAIL: '1' }, ['probe.cjs', '--keep']);
  run({ FAIL: '1' });
  const unknown = path.join(tests, 'failures/desktop-abcdef');
  fs.mkdirSync(unknown);
  fs.writeFileSync(path.join(unknown, 'notes.txt'), 'mine');
  fs.symlinkSync(path.join(root, 'outside'), path.join(tests, 'running/desktop-abcdef'), 'junction');
  const summary = await manageTests('clean');
  assert.equal(summary.debug.count, 2);
  assert.equal(summary.failures.count, 0);
  assert.equal(files('debug').filter(file => file.endsWith('profile.json')).length, 2);
  assert.equal(fs.readFileSync(path.join(unknown, 'notes.txt'), 'utf8'), 'mine');
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'untouched');
});

test('active work survives clean and abrupt termination is reclaimed by the next invocation', async t => {
  const { root, env, run, files, manageTests } = fixture(t);
  const child = spawn(process.execPath, ['-e', `
    const { scratchDirectory } = require('./desktop/test/output.cjs');
    process.send(scratchDirectory('active-', []));
    process.on('message', () => {});
  `], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => child.kill());
  const exited = once(child, 'exit');
  const [directory] = await Promise.race([once(child, 'message'), exited.then(() => { throw Error('startup failed'); })]);
  assert.equal((await manageTests('clean')).running.count, 1);
  assert.ok(fs.statSync(directory).isDirectory());
  child.kill('SIGKILL');
  await exited;
  assert.equal((await manageTests('status')).running.count, 1);
  run();
  assert.deepEqual(files('running'), []);
});
