'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

function normalize(value) {
  if (typeof value !== 'string' || value.length > 48) throw new Error('invalid');
  if (!value) return '';
  const parts = value.split('+').map(v => v.trim().toUpperCase());
  const key = parts.pop();
  const modifiers = ['Ctrl', 'Alt', 'Shift'].filter(m => parts.includes(m.toUpperCase()));
  if (!/^(?:[A-Z0-9]|F[1-9]|F1[0-2])$/.test(key) || modifiers.length !== parts.length ||
      (!modifiers.includes('Ctrl') && !modifiers.includes('Alt'))) throw new Error('invalid');
  return [...modifiers, key].join('+');
}

class Hotkeys {
  constructor(registry, toggle, save, saved = [], canTrigger = () => true) {
    this.registry = registry;
    this.toggle = toggle;
    this.save = save;
    this.profiles = new Map();
    this.entries = new Map();
    this.active = new Map();
    this.busy = new Set();
    this.busyKeys = new Set();
    this.lastPress = new Map();
    // Each key remembers which registrations actually observed this press.
    // A weak set avoids keeping retired registrations alive through rebinds.
    this.pressSources = new Map();
    this.canTrigger = canTrigger;
    this.closed = false;
    for (const item of saved) {
      if (item && typeof item.dir === 'string' && typeof item.id === 'string' && item.key) {
        this.entries.set(item.dir, item);
      }
    }
  }

  recordPress(item, now) {
    this.lastPress.set(item.key, now);
    if (!this.pressSources.has(item.key)) this.pressSources.set(item.key, new WeakSet());
    this.pressSources.get(item.key).add(item);
  }

  register(item) {
    const { dir, id, key } = item;
    if (!key || normalize(key) !== key) throw new Error('invalid');
    const trigger = async () => {
      if (this.closed) return;
      const now = performance.now();
      const last = this.lastPress.get(key) ?? -Infinity;
      const continuous = now - last < 1300;
      if (!continuous) this.pressSources.delete(key);
      if (this.active.get(dir) !== item || this.profiles.get(dir) !== id) {
        // A retired source may only extend the same uninterrupted input.
        // It never gains command authority, regardless of reply ordering.
        if (this.pressSources.get(key)?.has(item)) this.lastPress.set(key, now);
        return;
      }
      this.recordPress(item, now);
      if (!this.canTrigger(dir, key) || continuous || this.busy.has(dir) || this.busyKeys.has(key)) return;
      this.busy.add(dir);
      this.busyKeys.add(key);
      try { await this.toggle(dir, id, key); }
      finally {
        // A handoff may deliver only retired callbacks during the request.
        // Start a fresh quiet interval at completion, not at the first press.
        if (!this.closed && this.active.get(dir) !== item) {
          this.recordPress(item, performance.now());
        }
        this.busy.delete(dir);
        this.busyKeys.delete(key);
      }
    };
    if (!this.registry.register(key, trigger)) throw new Error('conflict');
  }

  sync(profiles) {
    if (this.closed) return;
    this.profiles = new Map(Object.entries(profiles));
    let changed = false;
    for (const [dir, item] of this.entries) {
      if (this.profiles.get(dir) !== item.id) {
        if (this.active.delete(dir)) this.registry.unregister(item.key);
        if (this.profiles.get(dir) === null) continue;
        this.entries.delete(dir);
        changed = true;
      } else if (!this.active.has(dir)) {
        // Give each registration its own identity so a queued callback from
        // before a temporary suspension cannot become valid again.
        const active = { ...item };
        try { this.register(active); this.active.set(dir, active); }
        catch { /* show the failed registration in Settings */ }
      }
    }
    if (changed) this.save([...this.entries.values()]);
  }

  bind(dir, value) {
    const id = this.profiles.get(dir);
    if (this.closed || !id) throw new Error('missing');
    const key = normalize(value);
    const previous = this.active.get(dir);
    if (previous?.key === key) return;
    const item = { dir, id, key };
    const next = new Map(this.entries);
    if (key) {
      if ([...next.values()].some(row => row.dir !== dir && row.key === key)) throw new Error('conflict');
      this.register(item);
      next.set(dir, item);
    } else next.delete(dir);
    try { this.save([...next.values()]); }
    catch (error) {
      if (key) this.registry.unregister(key);
      throw error;
    }
    this.entries = next;
    if (key) this.active.set(dir, item);
    else this.active.delete(dir);
    if (previous) this.registry.unregister(previous.key);
  }

  suspend() {
    this.profiles.clear();
    for (const { key } of this.active.values()) this.registry.unregister(key);
    this.active.clear();
  }

  close() {
    this.closed = true;
    this.pressSources.clear();
    this.suspend();
  }
}

function attachHotkeys({ ipcMain, registry, filename, getWindow, pageUrl, request, ready, failed }) {
  let saved = [], corrupt = false;
  try {
    if (fs.existsSync(filename)) {
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw new Error('invalid');
      saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (!Array.isArray(saved) || saved.some(row => !row || typeof row.dir !== 'string' ||
          typeof row.id !== 'string' || !row.key || normalize(row.key) !== row.key) ||
          new Set(saved.map(row => row.dir)).size !== saved.length ||
          new Set(saved.map(row => row.key)).size !== saved.length) throw new Error('invalid');
    }
  } catch { saved = []; corrupt = true; }
  // A socket timeout doesn't cancel an already dispatched server operation.
  // Fence its sequence under the backend launch lock before reusing either
  // the target or the accelerator. Only the fence, never the toggle, is retried.
  let sequence = 0;
  const uncertain = new Map();
  function available(dir, key) {
    return ready() && !uncertain.has(dir) && ![...uncertain.values()].some(item => item.key === key);
  }
  function settle(dir, item) {
    item.pending ??= Promise.resolve().then(() =>
      request({ action: 'settle', dir, sequence: item.sequence })
    ).then(result => {
      if (result?.settled !== item.sequence) throw new Error('unavailable');
      if (uncertain.get(dir) === item) {
        const now = performance.now();
        manager.lastPress.set(item.key, now);
        const current = manager.active.get(dir);
        if (current) manager.lastPress.set(current.key, now);
        uncertain.delete(dir);
      }
    }).catch(() => { item.pending = null; });
    return item.pending;
  }
  const manager = new Hotkeys(registry, async (dir, id, key) => {
    const ticket = ++sequence;
    try { await request({ action: 'toggle', dir, id, key, sequence: ticket }); }
    catch {
      const item = { key, sequence: ticket };
      uncertain.set(dir, item);
      await settle(dir, item);
      failed();
    }
  }, entries => {
    const pending = filename + '.' + randomUUID();
    const data = JSON.stringify(entries);
    if (Buffer.byteLength(data) > 65536) throw new Error('too large');
    fs.writeFileSync(pending, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(pending, filename);
  }, saved, available);

  let pending;
  function refresh() {
    if (!ready() || corrupt || manager.closed) return Promise.reject(new Error('unavailable'));
    pending ??= request({ action: 'list' }).then(list => {
      if (!ready() || manager.closed) throw new Error('unavailable');
      if (!list || typeof list !== 'object' || Array.isArray(list) ||
          Object.values(list).some(id => id !== null && (typeof id !== 'string' || !id))) {
        throw new Error('unavailable');
      }
      manager.sync(list);
    }).catch(error => {
      manager.suspend();
      throw error;
    }).finally(() => { pending = null; });
    return pending;
  }
  function trusted(event) {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || !event.senderFrame) return false;
    const url = new URL(event.senderFrame.url);
    return url.origin === new URL(pageUrl()).origin && url.pathname === '/';
  }
  ipcMain.handle('yab:shortcut', async (event, dir, value, expected) => {
    if (!trusted(event) || typeof dir !== 'string') throw new Error('Invalid request');
    try {
      await refresh();
      const id = manager.profiles.get(dir);
      if (!trusted(event) || !id || manager.closed) return { error: 'unavailable' };
      if (value !== undefined) {
        if (expected !== id) return { error: 'missing' };
        manager.bind(dir, value);
      }
      const key = manager.entries.get(dir)?.key || '';
      return { id, key, error: key && !manager.active.has(dir) ? 'conflict' : '' };
    } catch (error) {
      return { error: ['invalid', 'conflict', 'missing'].includes(error.message) ? error.message : 'unavailable' };
    }
  });
  const poll = () => {
    if (!ready()) manager.suspend();
    else if (!corrupt) {
      for (const [dir, item] of uncertain) void settle(dir, item);
      if (manager.entries.size) void refresh().catch(failed);
    }
  };
  const timer = setInterval(poll, 3000);
  timer.unref();
  return { poll, close() { clearInterval(timer); manager.close(); } };
}

module.exports = { Hotkeys, attachHotkeys };
