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

test('only the main page may bind, persistent conflicts retry and stale profiles never toggle', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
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
  now += 1400;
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

test('a held accelerator and a pending target both survive repeated handoffs', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const keys = new Map(), running = new Set(), starts = [];
  let peak = 0, release, gate, fail = false, rejected;
  const manager = new Hotkeys({
    register(key, fn) { if (keys.has(key)) return false; keys.set(key, fn); return true; },
    unregister(key) { keys.delete(key); },
  }, async dir => {
    if (!running.delete(dir)) {
      running.add(dir);
      starts.push(dir);
      peak = Math.max(peak, running.size);
    }
    if (gate) await gate;
  }, () => {
    if (fail) { rejected = keys.get('Alt+F8'); throw new Error('write failed'); }
  });
  manager.sync({ a: '1', b: '2', c: '3' });
  const key = 'Ctrl+F9';
  manager.bind('a', key);
  manager.bind('c', 'Alt+F7');
  const stale = [];
  for (let i = 0; i < 32; i++) {
    const [from, to] = i % 2 ? ['b', 'a'] : ['a', 'b'];
    const old = keys.get(key);
    stale.push(old);
    now += 2000;
    gate = new Promise(resolve => { release = resolve; });
    const active = old();
    fail = true;
    assert.throws(() => manager.bind(from, 'Alt+F8'), /write failed/);
    fail = false;
    await rejected();
    assert.equal(keys.get(key), old);
    manager.bind(from, 'Shift+Alt+T');
    manager.bind(to, 'ctrl+f9');
    now += 5000;
    const other = keys.get(key);
    await Promise.all([...stale.map(fn => fn()), other(), keys.get('Alt+Shift+T')()]);
    assert.deepEqual([...running], [from]);
    release();
    await active;
    gate = null;
    // Repeated presses keep extending the repeat window, including across a rebind.
    for (let j = 0; j < 100; j++) {
      now += 100;
      await other();
    }
    assert.deepEqual([...running], [from]);
    now += 2000;
    const stop = keys.get('Alt+Shift+T')();
    await Promise.all([stop, keys.get('Alt+Shift+T')()]);
    manager.bind(from, '');
    assert.equal(running.size, 0);
    assert.equal(starts.length, i + 1);
  }
  assert.equal(peak, 1);
  assert.deepEqual(starts, Array.from({ length: 32 }, (_, i) => i % 2 ? 'b' : 'a'));
  now += 2000;
  gate = new Promise(resolve => { release = resolve; });
  const a = keys.get(key)(), c = keys.get('Alt+F7')();
  assert.deepEqual([...running], ['a', 'c']);
  assert.equal(peak, 2);
  release();
  await Promise.all([a, c]);
  manager.close();
  await Promise.all(stale.map(fn => fn()));
  assert.equal(starts.length, 34);
});

test('timeout quarantines only the affected key and directory until a matching fence', async t => {
  let now = 0, invoke, fences = 0, failures = 0, blocked = true;
  t.mock.method(performance, 'now', () => now);
  const base = await require('./output.cjs').testDirectories([])('hotkey-');
  const pageUrl = () => 'http://127.0.0.1:32123/';
  const senderFrame = { url: pageUrl() }, sender = { mainFrame: senderFrame };
  const event = { sender, senderFrame }, keys = new Map(), starts = [], live = new Set();
  let peak = 0;
  const owner = attachHotkeys({
    ipcMain: { handle(_, fn) { invoke = fn; } }, pageUrl,
    filename: require('node:path').join(base, 'bindings.json'),
    getWindow: () => ({ isDestroyed: () => false, webContents: sender }),
    registry: {
      register(key, fn) { keys.set(key, fn); return true; },
      unregister(key) { keys.delete(key); },
    },
    ready: () => true, failed: () => { failures++; },
    request: async body => {
      if (body.action === 'list') return { a: '1', b: '2', c: '3' };
      if (body.action === 'settle') {
        fences++;
        if (fences === 1) throw new Error('offline');
        return { settled: blocked ? 0 : body.sequence };
      }
      if (body.sequence === 1) throw new Error('timeout');
      if (!live.delete(body.dir)) {
        live.add(body.dir);
        starts.push(body.dir);
        peak = Math.max(peak, live.size);
      }
      return {};
    },
  });
  const bind = async (d, k, id) => assert.equal((await invoke(event, d, k, id)).error, '');
  await bind('a', 'Ctrl+F9', '1');
  await keys.get('Ctrl+F9')();
  await bind('a', 'Alt+A', '1');
  await bind('b', 'Ctrl+F9', '2');
  await bind('c', 'Ctrl+C', '3');
  now += 5000;
  owner.poll();
  await new Promise(resolve => setImmediate(resolve));
  await Promise.all([...keys.values()].map(fn => fn()));
  assert.deepEqual([...live], ['c']);
  assert.equal(failures, 1);
  now += 2000;
  await keys.get('Ctrl+F9')();
  blocked = false;
  owner.poll();
  await new Promise(resolve => setImmediate(resolve));
  now += 40; // The user is still holding the key when the fence returns.
  await keys.get('Ctrl+F9')();
  assert.deepEqual([...live], ['c']);
  now += 2000;
  await keys.get('Ctrl+C')();
  await keys.get('Ctrl+F9')();
  assert.deepEqual(starts, ['c', 'b']);
  assert.deepEqual([...live], ['b']);
  assert.equal(peak, 1);
  owner.close();
});

test('a delayed stop cannot replay as a start on a newly bound target', async t => {
  let now = 0, release;
  t.mock.method(performance, 'now', () => now);
  const keys = new Map(), starts = [], live = new Set();
  let peak = 0;
  const manager = new Hotkeys({
    register(key, fn) { keys.set(key, fn); return true; },
    unregister(key) { keys.delete(key); },
  }, async dir => {
    if (live.has(dir)) {
      await new Promise(resolve => { release = resolve; });
      live.delete(dir);
    } else {
      starts.push(dir);
      live.add(dir);
      peak = Math.max(peak, live.size);
    }
  }, () => {});
  const key = 'Ctrl+F9';
  manager.sync({ a: '1', b: '2' });
  manager.bind('a', key);
  const old = keys.get(key);
  await old();
  now += 2000;
  const stopping = old();
  manager.bind('a', '');
  manager.bind('b', key);
  now += 10000;
  await Promise.all([old(), keys.get(key)()]);
  assert.deepEqual([...live], ['a']);
  release();
  await stopping;
  await keys.get(key)();
  assert.equal(live.size, 0);
  now += 2000;
  await old();
  await keys.get(key)();
  assert.deepEqual(starts, ['a', 'b']);
  assert.deepEqual([...live], ['b']);
  assert.equal(peak, 1);
  manager.close();
});

for (const stream of ['old', 'current', 'mixed']) {
  test('handoff requires a quiet interval after the acknowledgement: ' + stream, async t => {
    let now = 0, release;
    t.mock.method(performance, 'now', () => now);
    const keys = new Map(), starts = [], live = new Set();
    const manager = new Hotkeys({
      register(key, fn) { keys.set(key, fn); return true; },
      unregister(key) { keys.delete(key); },
    }, async dir => {
      if (live.delete(dir)) return;
      live.add(dir);
      starts.push(dir);
      if (dir === 'a') await new Promise(resolve => { release = resolve; });
    }, () => {});
    manager.sync({ a: '1', b: '2' });
    manager.bind('a', 'Ctrl+F9');
    const old = keys.get('Ctrl+F9'), first = old();
    manager.bind('a', 'Alt+A');
    manager.bind('b', 'Ctrl+F9');
    const current = keys.get('Ctrl+F9');
    for (let i = 0; i < 42; i++) {
      now += 41;
      await (stream === 'old' || (stream === 'mixed' && i % 2) ? old : current)();
    }
    release();
    await first;
    now += 41;
    await current();
    assert.deepEqual(starts, ['a']);
    now += 1400;
    await keys.get('Alt+A')();
    await old();
    await current();
    assert.deepEqual(starts, ['a', 'b']);
    assert.deepEqual([...live], ['b']);
    manager.close();
  });
}

for (const commandFirst of [false, true]) {
  test('a previously unused key held through recovery, command first: ' + commandFirst, async t => {
    let now = 0, invoke, attempts = 0, running = false, starts = 0, id = '1';
    t.mock.method(performance, 'now', () => now);
    const base = await require('./output.cjs').testDirectories([])('hotkey-');
    const keys = new Map(), senderFrame = { url: 'http://127.0.0.1:32123/' };
    const sender = { mainFrame: senderFrame }, event = { sender, senderFrame };
    const owner = attachHotkeys({
      ipcMain: { handle(_, fn) { invoke = fn; } }, pageUrl: () => senderFrame.url,
      filename: require('node:path').join(base, 'bindings.json'),
      getWindow: () => ({ isDestroyed: () => false, webContents: sender }),
      registry: {
        register(key, fn) { keys.set(key, fn); return true; },
        unregister(key) { keys.delete(key); },
      },
      ready: () => true, failed: () => {},
      request: async body => {
        if (body.action === 'list') return { a: id };
        if (body.action === 'settle') {
          if (++attempts === 1) throw new Error('offline');
          return { settled: attempts === 2 ? 999 : body.sequence };
        }
        if (commandFirst || body.sequence !== 1) {
          running = !running;
          if (running) starts++;
        }
        if (body.sequence === 1) throw new Error('timeout');
        return {};
      },
    });
    t.after(() => owner.close());
    await invoke(event, 'a', 'Ctrl+F9', id);
    await keys.get('Ctrl+F9')();
    await invoke(event, 'a', 'Alt+F4', id);
    const previous = keys.get('Alt+F4');
    for (let n = 0; n < 37; n++) {
      now += 41;
      if (n === 15) {
        owner.poll();
        await new Promise(resolve => setImmediate(resolve));
        id = null;
        await invoke(event, 'a');
        id = '1';
        await invoke(event, 'a');
      }
      await keys.get('Alt+F4')();
    }
    owner.poll();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 3);
    for (let n = 0; n < 12; n++) {
      now += 41;
      await previous();
      await keys.get('Alt+F4')();
    }
    assert.equal(running, commandFirst);
    assert.equal(starts, Number(commandFirst));
    now += 1400;
    await keys.get('Alt+F4')();
    assert.equal(running, !commandFirst);
    assert.equal(starts, 1);
  });
}

for (const mode of ['old', 'current', 'mixed']) {
  test('retired callbacks can carry continuous input across the acknowledgement: ' + mode, async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    for (const count of [0, 25, 30, 31, 32, 42, 43, 84]) {
      const keys = new Map(), starts = [], active = new Set();
      let release;
      const manager = new Hotkeys({
        register(key, fn) { keys.set(key, fn); return true; },
        unregister(key) { keys.delete(key); },
      }, async dir => {
        if (active.delete(dir)) return;
        active.add(dir);
        starts.push(dir);
        if (dir === 'a') await new Promise(done => { release = done; });
      }, () => {});
      manager.sync({ a: '1', b: '2', c: '3' });
      const key = 'Ctrl+F9';
      manager.bind('a', key);
      const old = keys.get(key), pending = old();
      manager.bind('a', 'Alt+A');
      manager.bind('b', key);
      manager.bind('c', 'Alt+C');
      const current = keys.get(key);
      async function repeat(n) {
        for (let i = 0; i < n; i++) {
          now += 41;
          await (mode === 'old' || (mode === 'mixed' && i % 2) ? old : current)();
        }
      }
      await repeat(42);
      release();
      await pending;
      await repeat(count);
      now += 41;
      await current();
      assert.deepEqual(starts, ['a'], String(count));
      assert.equal(keys.get(key), current);
      await keys.get('Alt+C')();
      assert.deepEqual([...active], ['a', 'c']);
      now += 1299;
      await current();
      assert.deepEqual(starts, ['a', 'c']);
      now += 1300;
      await old(); // isolated stale delivery must not delay a fresh press
      await keys.get('Alt+A')();
      await current();
      assert.deepEqual([...active], ['c', 'b']);
      assert.deepEqual(starts, ['a', 'c', 'b']);
      manager.close();
    }
  });
}

for (const order of ['reply', 'same-turn', 'rebind']) {
  test('continuous presses outlive chained handoffs: ' + order, async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    for (const source of ['old', 'middle', 'mixed', 'new']) {
      const keys = new Map(), starts = [], live = new Set();
      let release, fail = false, rejected;
      const manager = new Hotkeys({
        register(key, fn) { keys.set(key, fn); return true; },
        unregister(key) { keys.delete(key); },
      }, async dir => {
        if (live.delete(dir)) return;
        starts.push(dir);
        live.add(dir);
        if (dir === 'a') await new Promise(resolve => { release = resolve; });
      }, () => {
        if (fail) { rejected = keys.get('Alt+Q'); throw new Error('save failed'); }
      });
      const key = 'Ctrl+F9';
      manager.sync({ a: '1', b: '2', c: '3', d: '4' });
      manager.bind('a', key);
      const old = keys.get(key), pending = old();
      if (order !== 'rebind') release();
      if (order === 'reply') await pending;
      fail = true;
      assert.throws(() => manager.bind('a', 'Alt+Q'), /save failed/);
      fail = false;
      assert.equal(keys.get(key), old);
      manager.bind('a', 'Alt+A');
      manager.bind('b', key);
      const middle = keys.get(key);
      if (order === 'rebind') release();
      await pending;
      if (source === 'middle' || source === 'mixed') await middle();
      manager.bind('b', '');
      manager.bind('c', key);
      const current = keys.get(key);
      for (let n = 0; n < 43; n++) {
        now += 41;
        const fn = source === 'mixed' ? [old, middle, current][n % 3] :
          { old, middle, new: current }[source];
        await fn();
      }
      now += 41;
      await current();
      assert.deepEqual(starts, ['a'], source);
      assert.deepEqual([...live], ['a']);
      assert.equal(keys.get(key), current);
      manager.bind('d', 'Alt+Q');
      await rejected();
      await keys.get('Alt+Q')();
      assert.deepEqual([...live], ['a', 'd']);
      now += 1300;
      await old(); await middle();
      await keys.get('Alt+A')();
      await current();
      assert.deepEqual(starts, ['a', 'd', 'c']);
      assert.deepEqual([...live], ['d', 'c']);
      now += 1300;
      await current(); await keys.get('Alt+Q')();
      assert.equal(live.size, 0);
      manager.close();
    }
  });
}
