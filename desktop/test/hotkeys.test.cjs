const test = require('node:test');
const assert = require('node:assert/strict');
const { Hotkeys, attachHotkeys } = require('../hotkeys.cjs');

test('conflicts, rollback, repeat suppression and stale callbacks', async () => {
  const keys = new Map([['Ctrl+F8', true]]);
  const events = [];
  const manager = new Hotkeys({
    register(key, fn) { if (keys.has(key)) return false; keys.set(key, fn); return true; },
    unregister(key) { keys.delete(key); }
  }, async (dir, id) => events.push([dir, id]), () => {});
  manager.sync({ a: '1', b: '2' });
  assert.throws(() => manager.bind('a', 'A'));
  manager.bind('a', 'Ctrl+F7');
  manager.bind('b', 'Alt+F6');
  assert.throws(() => manager.bind('b', 'Ctrl+F7'));
  assert.throws(() => manager.bind('a', 'Ctrl+F8'));
  const old = keys.get('Ctrl+F7');
  await old(); await old();
  manager.sync({ a: '3', b: '2' });
  await old();
  assert.deepEqual(events, [['a', '1']]);
  manager.bind('b', '');
  manager.close();
  assert.deepEqual([...keys.keys()], ['Ctrl+F8']);
});

test('save failure rolls back registration, new keys cannot overlap an in-flight request', async () => {
  const keys = new Map();
  let count = 0, release, fail = false;
  const manager = new Hotkeys({
    register(key, fn) { keys.set(key, fn); return true; },
    unregister(key) { keys.delete(key); },
  }, () => new Promise(resolve => { count++; release = resolve; }), () => {
    if (fail) throw new Error('no space');
  });
  manager.sync({ a: '1' });
  manager.bind('a', 'Alt+F1');
  fail = true;
  assert.throws(() => manager.bind('a', 'Alt+F2'));
  assert.deepEqual([...keys.keys()], ['Alt+F1']);
  fail = false;
  const pending = keys.get('Alt+F1')();
  manager.bind('a', 'Alt+F3');
  await keys.get('Alt+F3')();
  assert.equal(count, 1);
  release();
  await pending;
  manager.close();
  assert.equal(keys.size, 0);
});

test('only the main page may bind, persistent conflicts retry and stale profiles never toggle', async () => {
  const fs = require('node:fs');
  const base = await require('./output.cjs').testDirectories([])('hotkey-');
  const filename = require('node:path').join(base, 'bindings.json');
  const pageUrl = () => 'http://127.0.0.1:32123/';
  const senderFrame = { url: pageUrl() }, sender = { mainFrame: senderFrame };
  const event = { sender, senderFrame };
  const keys = new Map();
  let invoke, ready = true, id = '1', requests = 0;
  const open = () => attachHotkeys({
    ipcMain: { handle(_, fn) { invoke = fn; } }, pageUrl, filename,
    getWindow: () => ({ isDestroyed: () => false, webContents: sender }),
    registry: {
      register(key, fn) { if (keys.has(key)) return false; keys.set(key, fn); return true; },
      unregister(key) { keys.delete(key); }
    },
    ready: () => ready, failed: assert.fail,
    request: async body => { if (body.action === 'list') return { a: id }; requests++; }
  });
  let owner = open();
  await assert.rejects(invoke({ sender, senderFrame: {} }, 'a'));
  senderFrame.url = pageUrl() + 'login';
  await assert.rejects(invoke(event, 'a'));
  senderFrame.url = pageUrl();
  assert.equal((await invoke(event, 'a', 'Alt+G', '1')).key, 'Alt+G');
  owner.close();
  keys.set('Alt+G', true);
  owner = open();
  assert.equal((await invoke(event, 'a')).error, 'conflict');
  keys.clear();
  assert.equal((await invoke(event, 'a')).error, '');
  ready = false;
  await keys.get('Alt+G')();
  assert.equal(requests, 0);
  ready = true;
  const saved = fs.readFileSync(filename, 'utf8');
  const stale = keys.get('Alt+G');
  id = null;
  assert.equal((await invoke(event, 'a')).error, 'unavailable');
  assert.equal(keys.size, 0);
  await stale();
  assert.equal(requests, 0);
  assert.equal(fs.readFileSync(filename, 'utf8'), saved);
  id = '1';
  assert.equal((await invoke(event, 'a')).key, 'Alt+G');
  await stale();
  assert.equal(requests, 0);
  await keys.get('Alt+G')();
  assert.equal(requests, 1);
  id = null;
  await invoke(event, 'a');
  id = '2';
  assert.equal((await invoke(event, 'a', 'Alt+B', '1')).error, 'missing');
  assert.equal(keys.size, 0);
  assert.equal(fs.readFileSync(filename, 'utf8'), '[]');
  owner.close();
  fs.writeFileSync(filename, '[{}]');
  owner = open();
  assert.equal((await invoke(event, 'a')).error, 'unavailable');
  owner.close();
  assert.equal(fs.readFileSync(filename, 'utf8'), '[{}]');
});

test('loopback literals use the same local boundary as the service', () => {
  const { isLoopback } = require('../webui.cjs');
  for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.2']) {
    assert.equal(isLoopback(host), true, host);
  }
  for (const host of ['::', '0.0.0.0', '127.1', '127.0.0.1.invalid', '::ffff:192.0.2.2', '192.0.2.2']) {
    assert.equal(isLoopback(host), false, host);
  }
});
