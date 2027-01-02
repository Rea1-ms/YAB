'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow } = require('electron');
const { watchConfigWrites } = require('./config-writes.cjs');

const root = path.resolve(__dirname, '../..');
const scratch = process.env.YAB_PUSH_TEST_DATA;
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('lang', 'zh-CN');
app.setPath('userData', path.join(scratch, 'browser'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let backend;
let window;
let logs = '';

async function main() {
  await app.whenReady();
  const url = await new Promise((resolve, reject) => {
    backend = spawn(path.join(root, '.venv/Scripts/python.exe'),
      ['-B', path.join(root, 'develop_tools/test/push_ui_server.py'), scratch],
      { cwd: root, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', YAB_DESKTOP_PORT_OVERRIDE: '' } });
    for (const stream of [backend.stdout, backend.stderr]) {
      stream.on('data', data => {
        logs += data.toString();
        const match = logs.match(/PUSH_UI_URL=(http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
    }
    backend.once('error', reject);
    backend.once('exit', code => reject(new Error(`Backend exited ${code}: ${logs}`)));
  });
  let healthy = false;
  for (let count = 0; count < 100; count++) {
    try { if ((await fetch(`${url}/api/health`)).ok) { healthy = true; break; } } catch {}
    await sleep(30);
  }
  assert.ok(healthy, 'Notification backend never became healthy: ' + logs);
  window = new BrowserWindow({ width: 1440, height: 1000, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      offscreen: true, backgroundThrottling: false } });
  const errors = [];
  window.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
  await window.loadURL(`${url}/#/account/settings`);
  const devtools = window.webContents.debugger;
  devtools.attach('1.3');
  const waitForSaved = await watchConfigWrites(devtools);
  const run = source => window.webContents.executeJavaScript(source);
  async function waitFor(source) {
    for (let count = 0; count < 150; count++) {
      if (await run(source)) return;
      await sleep(30);
    }
    const visible = await run('document.body.innerText');
    throw new Error('UI condition timed out: ' + source + '\n' + errors.join('\n')
      + '\nPage: ' + visible + '\nBackend: ' + logs);
  }
  async function click(label) {
    await run(`Array.from(document.querySelectorAll('.push-settings button')).find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
    await sleep(40);
  }
  async function input(selector, value, event = 'input') {
    await run(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true })); })()`);
    await sleep(20);
  }
  async function savedProfile() {
    return JSON.parse(await fs.readFile(path.join(scratch, 'config/account/config.json'), 'utf8'));
  }
  async function saved() {
    return (await savedProfile()).push_onepush;
  }
  const waitForConfig = (key, matches) => waitForSaved('set', params => params.key === key && matches(params.value));
  const section = id => run('document.querySelector("[aria-controls=' + id + ']").click()');
  async function reloadPushSettings() {
    await new Promise(resolve => {
      window.webContents.once('did-finish-load', resolve);
      window.webContents.reload();
    });
    await waitFor('!!document.querySelector("#push-settings-tab")');
    await section('push-settings');
  }
  const settingsLink = '.sidebar a[href$="/settings"]';
  const marked = selector => `document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-describedby')?.split(' ').includes('attention-notice') === true`;
  async function checkAttention(selectors, expected) {
    for (const selector of selectors) {
      const visibleMarker = await run(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        return element && (element.classList.contains('attention') || !!element.querySelector('.attention'));
      })()`);
      assert.equal(visibleMarker, expected, selector);
      assert.equal(await run(marked(selector)), expected, selector);
    }
  }
  const listenerMarkers = [settingsLink, '#global-settings-tab', '.web-settings .head'];
  const shortcutMarkers = [settingsLink, '#profile-settings-tab', '.shortcut-settings .head'];
  const webFile = path.join(scratch, 'config/webui.json');
  const activePort = new URL(url).port;
  const changedPort = activePort === '24467' ? '24468' : '24467';
  assert.equal(await run('!!document.querySelector(".shortcut-settings")'), false);

  await section('push-settings');
  await waitFor('Array.from(document.querySelector("#push-provider-0")?.options ?? []).some(option => option.value === "system")');
  for (const selector of ['#push-0-token', '#push-proxy-0']) {
    assert.equal(await run(`document.querySelector('${selector}').type`), 'password');
  }
  assert.equal(await run('document.querySelector("#push-0-token").value'), 'offline-ui-token');
  assert.equal(await run('document.querySelector("#push-proxy-0").value'), 'http://127.0.0.1:1080');
  await click('添加渠道');
  await input('#push-provider-1', 'lark', 'change');
  await input('#push-1-webhook', 'https://notify.invalid/offline-hook');
  // Test and autosave both use the edited channel.
  await run('document.querySelectorAll(".push-channel")[1].querySelector(":scope > button").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("推送成功"))');
  assert.equal(JSON.parse(await fs.readFile(path.join(scratch, 'deliveries.json'), 'utf8')).length, 1);
  await waitForConfig('push_onepush', channels => channels[1]?.params.webhook === 'https://notify.invalid/offline-hook');
  assert.equal((await saved())[1].params.webhook, 'https://notify.invalid/offline-hook');
  await section('profile-settings');
  await input('#adbPort', '6550');
  await waitForConfig('adbPort', port => String(port) === '6550');
  await section('global-settings');
  await waitFor('document.querySelector("#web-listen-port")?.matches(":enabled")');
  await input('#web-listen-port', '65536');
  await input('#web-listen-port', '65536', 'change');
  await waitFor(`document.querySelector('#web-listen-port[aria-invalid=true]') && document.querySelector('#web-port-error')?.textContent.includes('65535')`);
  await input('#web-listen-port', changedPort);
  await input('#web-listen-port', changedPort, 'change');
  await waitForSaved('webui_save', values => values.port === Number(changedPort));
  assert.equal(await run(`document.querySelector('#web-port-error')`), null);
  assert.equal(JSON.parse(await fs.readFile(webFile, 'utf8')).port, Number(changedPort));
  await waitFor(marked('.web-settings .head'));
  await checkAttention(listenerMarkers, true);
  await checkAttention(['#profile-settings-tab'], false);
  if (await run('innerWidth >= 1440')) await checkAttention(['.section-directory button'], true);

  await run('location.hash = "#/account/home"');
  await waitFor('!document.querySelector(".settings-page")');
  await checkAttention([settingsLink], true);
  await run('history.back()');
  await waitFor('!!document.querySelector("#profile-settings-tab")');
  await section('profile-settings');
  await waitFor('document.querySelector("#adbPort")?.value === "6550"');
  await section('push-settings');
  assert.equal(await run('document.querySelector("#push-1-webhook")?.value'), 'https://notify.invalid/offline-hook');
  await section('global-settings');
  await waitFor('document.querySelector("#web-listen-port")?.matches(":enabled")');
  assert.equal(await run('document.querySelector("#web-listen-port").value'), changedPort);
  await checkAttention(listenerMarkers, true);
  await input('#web-listen-port', activePort);
  await input('#web-listen-port', activePort, 'change');
  await waitForSaved('webui_save', values => values.port === Number(activePort));
  await waitFor(`!(${marked('.web-settings .head')})`);
  await checkAttention(listenerMarkers, false);
  assert.equal(await run(`(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return box('.address .copy').right <= box('.address-row').right &&
      box('.address-row').bottom < box('.address .hint').top;
  })()`), true);
  assert.equal(await run('getComputedStyle(document.querySelector(".address a")).textDecorationLine'), 'none');
  await run('navigator.clipboard.writeText = async text => { window.copiedAddress = text; }; document.querySelector(".address .copy").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("已复制地址"))');
  assert.equal(await run('window.copiedAddress'), url);
  // Invalid JSON stays in the editor while unrelated settings still autosave.
  await section('push-settings');
  const motion = value => devtools.sendCommand('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value }],
  });
  const channel = 'document.querySelectorAll(".push-channel")[1]';
  const extra = channel + '.querySelector(".extra-content")';
  const toggleExtra = () => run(channel + '.querySelector(".extra-toggle").click()');
  await motion('no-preference');
  await toggleExtra();
  await waitFor(extra + '?.getAnimations().length > 0');
  await waitFor(extra + '?.getAnimations().length === 0');
  await toggleExtra();
  await waitFor(extra + '?.getAnimations().length > 0');
  await waitFor('!' + extra);
  await motion('reduce');
  await toggleExtra();
  await waitFor('!!' + extra);
  assert.equal(await run(extra + '.getAnimations().length'), 0);
  const beforeInvalid = await saved();
  await input('.push-channel .extra-content textarea', '{');
  await waitFor('document.querySelector(".push-settings [role=status]")?.textContent.includes("有效的 JSON")');
  await section('profile-settings');
  await waitFor('document.querySelector("#adbPort:enabled")?.offsetWidth > 0');
  await input('#adbPort', '6551');
  await waitForConfig('adbPort', port => String(port) === '6551');
  assert.equal(String((await savedProfile()).adbPort), '6551');
  assert.deepEqual(await saved(), beforeInvalid);
  await section('push-settings');
  const paramsField = extra + '.querySelector("textarea")';
  await devtools.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await run(paramsField + '.focus()');
  await waitFor(`${paramsField}.value === '{'`);
  await input('.push-channel .extra-content textarea', '{"title":"offline"}');
  await waitForConfig('push_onepush', channels => channels[1]?.params.title === 'offline');
  await run(paramsField + '.blur()');
  await waitFor(`!${paramsField}.value.includes('offline')`);
  await run(paramsField + '.focus()');
  await waitFor(`${paramsField}.value.includes('offline')`);
  await run(paramsField + '.blur()');
  await waitFor(`Array.from(document.querySelectorAll('.push-settings [role=status]')).every(status => !status.textContent.trim())`);
  assert.equal(await run('document.querySelector(".push-settings .validation-error")'), null);

  // Native notifications have no credential or proxy controls. Test a disabled
  // channel with the task triggers still off, and preserve it across a reload.
  await click('添加渠道');
  await input('#push-proxy-2', 'http://127.0.0.1:1080');
  await input('#push-provider-2', 'system', 'change');
  assert.equal(await run(`Array.from(document.querySelectorAll('.push-channel')).every((channel, i) => {
    const title = document.getElementById(channel.getAttribute('aria-labelledby'));
    return title?.textContent.trim().endsWith(String(i + 1)) && channel.contains(title)
      && [...channel.querySelectorAll('.channel-head button, :scope > button')].every(button =>
        button.getAttribute('aria-describedby') === title.id);
  })`), true, 'each repeated channel action identifies its own channel');
  assert.equal(await run('document.querySelectorAll(".push-channel")[2].querySelectorAll("input, textarea").length'), 0);
  assert.equal(await run('document.querySelector("#push-proxy-2")'), null);
  await run('document.querySelectorAll(".push-channel")[2].querySelector(".channel-head [role=switch]").click()');
  await run('document.querySelectorAll(".push-channel")[2].querySelector(":scope > button").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("已提交系统通知"))');
  const deliveries = JSON.parse(await fs.readFile(path.join(scratch, 'deliveries.json'), 'utf8'));
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[1].method, 'system');
  assert.equal(deliveries[1].app_id, 'org.baas.desktop');
  await waitForConfig('push_onepush', channels => channels[2]?.provider === 'system' && !channels[2].enabled);
  assert.deepEqual((await saved())[2], { provider: 'system', enabled: false, params: {}, proxy: '' });
  await reloadPushSettings();
  await waitFor('document.querySelector("#push-provider-2")?.value === "system"');
  assert.equal(await run('document.querySelectorAll(".push-channel")[2].querySelector(".channel-head [role=switch]").getAttribute("aria-checked")'), 'false');

  const measurements = [];
  for (const width of [1800, 1440, 900, 520, 360]) {
    window.setSize(width, 1000);
    await sleep(100);
    const measured = await run(`(() => {
      const card = document.querySelector('.push-settings');
      const rect = card.getBoundingClientRect();
      const controls = [...card.querySelectorAll('input, select, textarea')].filter(item => item.getBoundingClientRect().width);
      const edge = card.querySelector('#push-provider-2').getBoundingClientRect().right;
      const switchOffsets = [...card.querySelectorAll('.switch-field [role=switch]')]
        .map(toggle => Math.abs(toggle.getBoundingClientRect().right - edge));
      const page = document.querySelector('.settings-page');
      const nav = document.querySelector('.settings-page [role=tablist]');
      return { width: innerWidth, cardWidth: rect.width, switchOffsets, overflow: card.scrollWidth - card.clientWidth,
        pageOverflow: page.scrollWidth - page.clientWidth,
        sectionVisible: rect.width > 0 && nav.scrollWidth <= nav.clientWidth,
        controlsContained: controls.every(item => { const bounds = item.getBoundingClientRect(); return bounds.left >= rect.left && bounds.right <= rect.right + 1; }) };
    })()`);
    assert.ok(measured.overflow <= 1 && measured.pageOverflow <= 1, JSON.stringify(measured));
    assert.equal(await run(`(() => {
      const channel = document.querySelector('#push-provider-2').closest('.push-channel');
      return channel.querySelector('.hint').getBoundingClientRect().bottom <
        channel.querySelector(':scope > button').getBoundingClientRect().top;
    })()`), true);
    assert.ok(measured.sectionVisible && measured.cardWidth <= 920, JSON.stringify(measured));
    assert.ok(measured.controlsContained, JSON.stringify(measured));
    assert.ok(measured.switchOffsets.length >= 2 && measured.switchOffsets.every(offset => offset <= 1), JSON.stringify(measured));
    measurements.push(measured);
  }
  assert.ok(measurements.some(item => item.cardWidth > 700), 'exercise a wide notification card');

  await click('移除渠道');
  await click('移除渠道');
  await click('移除渠道');
  await waitForConfig('push_onepush', channels => channels.length === 0);
  assert.deepEqual(await saved(), []);
  await reloadPushSettings();
  await waitFor('document.querySelector(".push-settings .empty")?.textContent.includes("尚未配置推送渠道")');
  assert.equal(await run('document.querySelectorAll(".push-channel").length'), 0);
  await run('location.hash = "#/account/home"');
  await waitFor('document.querySelector(".log-body")?.textContent.includes("NEEDLE first")');
  await input('.log-search', 'needle');
  await input('.log-level', '2', 'change');
  await waitFor('document.querySelectorAll(".log-line").length === 1');
  await run('document.querySelector(".log-actions [aria-pressed]").click()');
  await run('fetch("/fixture").then(res => res.ok)');
  await waitFor('document.querySelectorAll(".log-line").length === 2');
  assert.equal(await run('document.querySelector(".log-actions [aria-pressed]").ariaPressed'), 'false');
  async function checkDownload(filename) {
    const visible = await run('document.querySelector(".log-body").textContent');
    assert.doesNotMatch(visible, /MARK|MOCK-/);
    await run('navigator.clipboard.writeText = async text => {window.copiedLog=text}; document.querySelector("[aria-label=复制日志]").click()');
    const copied = await run('window.copiedLog');
    assert.doesNotMatch(copied, /MARK|MOCK-/);
    const destination = path.join(scratch, filename);
    const done = new Promise(resolve => window.webContents.session.once('will-download', (_, item) => {
      item.setSavePath(destination);
      item.once('done', (_, state) => resolve(state));
    }));
    await run('document.querySelector(".export-log").click()');
    assert.equal(await done, 'completed');
    assert.equal(await fs.readFile(destination, 'utf8'), copied);
    return copied;
  }
  const copied = await checkDownload('filtered.txt');
  assert.match(copied, /first.*\n.*second/);
  assert.doesNotMatch(copied, /other|ignored/);
  await input('.log-search', 'absent');
  assert.equal(await run('document.querySelector(".export-log").disabled'), true);
  await input('.log-search', '');
  await input('.log-level', '0', 'change');
  async function clearDisplay() {
    await run('document.querySelector("[aria-label=清空当前日志显示]").click()');
    await waitFor('document.querySelectorAll(".log-line").length === 0');
  }
  await run('fetch("/boundary/before").then(res => res.ok)');
  await waitFor('document.querySelector(".log-body").textContent.includes("before-clear")');
  await clearDisplay();
  await run('document.querySelector(".system-log").click()');
  await waitFor('document.querySelector(".log-body")?.textContent.includes("system-example")');
  assert.doesNotMatch(await run('document.querySelector(".log-body").textContent'), /MARK|needle/i);
  assert.match(await checkDownload('system-before.txt'), /system-example/);
  await clearDisplay();
  await run('fetch("/boundary/after").then(res => res.ok)');
  await run('document.querySelector(".system-log + button").click()');
  await waitFor('document.querySelector(".log-body").textContent.includes("system-rollback")');
  const refreshed = await checkDownload('system-after.txt');
  assert.match(refreshed, /system-same/);
  assert.doesNotMatch(refreshed, /system-example|system-before/);
  await run('document.querySelector(".system-log").click()');
  await waitFor('document.querySelector(".log-body").textContent.includes("json telegram final")');
  const boundary = await checkDownload('boundary.txt');
  assert.equal(boundary.split('\n').length, 8);
  assert.match(boundary, /A-same\n.*B-rollback\n.*repeat\n.*repeat/);
  assert.doesNotMatch(boundary, /before-clear|needle|system-/i);
  await input('.log-level', '3', 'change');
  await run('fetch("/fixture-fragments").then(res => res.ok)');
  const outputs = [];
  for (const file of ['task-fragments.txt', 'system-fragments.txt']) {
    if (file.startsWith('system')) await run('document.querySelector(".system-log").click()');
    await waitFor('document.querySelector(".log-body").textContent.includes("healthy telegram json")');
    outputs.push(await checkDownload(file), await run('document.querySelector(".log-body").textContent'));
  }
  for (const text of outputs) {
    assert.doesNotMatch(text, /FAKE-|ZXcv|Y78A|HEAD9|TAIL7|END8/);
    assert.equal(text.match(/raw \[\*\*\*\]/g).length, 14);
    for (const [sample, count] of [['edge [[***]', 8], ['[***]]', 8], ['edge /[***]', 7],
      ['[***]/', 7], ['prefix[***]', 7], ['[***]suffix', 7]]) {
      assert.equal(text.split(sample).length - 1, count, sample);
    }
  }
  await run('location.hash = "#/default_config/home"');
  await waitFor('document.querySelector(".log-body")?.textContent.includes("another profile")');
  assert.doesNotMatch(await run('document.querySelector(".log-body").textContent'), /needle|system-example/i);
  assert.equal((await fetch(url + '/api/diagnostics?path=other')).status, 400);
  assert.equal((await fetch(url + '/api/desktop-shortcuts', { method: 'POST' })).status, 403);
  await run('location.hash = "#/update"');
  await waitFor('document.querySelector(".upstream a")');
  const upstream = await run('document.querySelector(".upstream a").href');
  const metadata = (await fs.readFile(path.join(root, 'pyproject.toml'), 'utf8')).split('[tool.yab.upstream]')[1];
  const revision = metadata.match(/commit = "([0-9a-f]{40})"/)[1];
  assert.ok(upstream.endsWith('/commit/' + revision));
  assert.ok((await run('document.querySelector(".upstream a").innerText')).includes(revision.slice(0, 8)));
  window.destroy();
  function createDesktopWindow() {
    window = new BrowserWindow({ width: 900, height: 900, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
        offscreen: true, backgroundThrottling: false, preload: path.join(root, 'desktop/preload.js') } });
    window.webContents.on('console-message', ({ level, message }) => { if (level === 'error') errors.push(message); });
  }
  createDesktopWindow();
  const { ipcMain } = require('electron');
  require('../window-mode.cjs').attachWindowSettings(ipcMain, {
    mode: { closeAction: '仅关闭窗口' }, filename: path.join(scratch, 'desktop-settings.json'),
    getWindow: () => window, pageUrl: () => url,
  });
  ipcMain.handle('yab-backend:get', () => ({ revision: 0, generation: 0, recovering: false, logs: [] }));
  ipcMain.handle('yab-update:get', () => ({ enabled: false, phase: 'idle' }));
  const keys = new Map();
  let shortcutOnline = true, occupied = '';
  let signal, release, timedOut;
  let expectedTimeout = false, failures = 0;
  let rejectFence = false, commandFirst = false, holdStart, startSeen;
  const accepted = new Promise(resolve => { signal = resolve; });
  const acknowledgement = new Promise(resolve => { release = resolve; });
  const control = require('../hotkeys.cjs').attachHotkeys({
    ipcMain, filename: path.join(scratch, 'hotkeys.json'), getWindow: () => window, pageUrl: () => url,
    registry: {
      register(key, fn) { if (key === occupied || keys.has(key)) return false; keys.set(key, fn); return true; },
      unregister(key) { keys.delete(key); }
    },
    ready: () => shortcutOnline, failed: () => {
      if (expectedTimeout) failures++;
      else errors.push('shortcut failed');
    },
    request: async body => {
      if (rejectFence && body.action === 'settle') throw new Error('offline');
      if (expectedTimeout && body.action === 'toggle') {
        timedOut = body;
        if (!commandFirst) throw new Error('timeout');
      }
      const res = await fetch(url + '/api/desktop-shortcuts', { method: 'POST',
        headers: { 'X-Yab-Desktop-Token': 'fixture-only' }, body: JSON.stringify(body) });
      assert.equal(res.status, 200);
      const result = await res.json();
      if (body.action === 'toggle' && expectedTimeout) throw new Error('timeout');
      if (body.action === 'toggle' && holdStart) {
        startSeen();
        await holdStart;
      }
      if (body.action === 'toggle' && body.sequence === 1) {
        signal();
        await acknowledgement;
      }
      return result;
    }
  });
  // A failed background read remains retryable from the web settings card.
  const savedWeb = await fs.readFile(webFile);
  await fs.writeFile(webFile, '{');
  await window.loadURL(url + '/#/account/settings');
  const shortcutReady = 'document.querySelector(".shortcut-settings input")?.matches(":enabled")';
  await waitFor(shortcutReady);
  await section('global-settings');
  await waitFor('document.querySelector(".web-settings [role=status] button:enabled")');
  assert.equal(await run('document.querySelector("#web-listen-port").disabled'), true);
  await fs.writeFile(webFile, savedWeb);
  await run('document.querySelector(".web-settings [role=status] button").click()');
  await waitFor('document.querySelector("#web-listen-port:enabled")?.value === ' + JSON.stringify(activePort));
  await checkAttention(listenerMarkers, false);
  await section('profile-settings');
  const originalSize = window.getSize();
  for (const width of [1200, 380]) {
    window.setSize(width, 900);
    await waitFor(width === 380 ? 'innerWidth < 500' : 'innerWidth > 900');
    const layout = await run(`(() => {
      const card = document.querySelector('.shortcut-settings');
      const box = selector => card.querySelector(selector).getBoundingClientRect();
      const input = box('input');
      const actions = box('.actions');
      return {
        hintAbove: box('.tip').bottom < input.top,
        statusBelow: box('[role=status]').top > Math.max(input.bottom, actions.bottom),
        wrapped: actions.top >= input.bottom,
        fits: card.scrollWidth <= card.clientWidth,
      };
    })()`);
    assert.deepEqual(layout, { hintAbove: true, statusBelow: true, wrapped: width === 380, fits: true });
  }
  window.setSize(...originalSize);
  const bind = async key => {
    await waitFor(shortcutReady);
    await input('.shortcut-settings input', key);
    await run('document.querySelector(".shortcut-settings .primary").click()');
    await waitFor(shortcutReady);
  };
  await waitFor(shortcutReady);
  await section('global-settings');
  await waitFor('document.querySelector(".desktop-settings .head")');
  await run('document.querySelector(".desktop-settings .head").click()');
  await waitFor('document.querySelector("#desktop-close-action:enabled")?.value === "仅关闭窗口"');
  assert.equal(await run(`document.querySelector('.desktop-settings .tip').getBoundingClientRect().bottom <
    document.querySelector('#desktop-close-action').getBoundingClientRect().top`), true);
  await section('profile-settings');
  await waitFor(shortcutReady);
  assert.equal(keys.size, 0);
  await bind('F7');
  await waitFor('document.querySelector(".shortcut-settings").innerText.includes("格式不正确")');
  await checkAttention(shortcutMarkers, true);
  await run('location.hash = "#/default_config/settings"');
  await waitFor('document.querySelector(".shortcut-settings input:enabled")?.value === ""');
  await checkAttention(shortcutMarkers, false);
  await run('location.hash = "#/account/settings"');
  await waitFor('document.querySelector(".shortcut-settings input:enabled")?.value === "F7"');
  await checkAttention(shortcutMarkers, true);
  await bind('ctrl+f7');
  assert.ok(keys.has('Ctrl+F7'));
  await checkAttention(shortcutMarkers, false);

  // Losing a registration must be detected even while the user is on Home.
  shortcutOnline = false;
  control.poll();
  const refreshShortcut = () => run('document.querySelector(".shortcut-settings .actions button:last-child").click()');
  await refreshShortcut();
  await waitFor('document.querySelector(".shortcut-settings").innerText.includes("无法确认快捷键状态")');
  await checkAttention(shortcutMarkers, true);
  occupied = 'Ctrl+F7';
  shortcutOnline = true;
  await run('location.hash = "#/account/home"');
  await waitFor('!!document.querySelector(".run-toggle")');
  await waitFor(marked(settingsLink));
  await run('location.hash = "#/account/settings"');
  await waitFor('document.querySelector(".shortcut-settings")?.innerText.includes("已被占用")');
  await checkAttention(shortcutMarkers, true);
  occupied = '';
  await refreshShortcut();
  await waitFor(shortcutReady);
  await checkAttention(shortcutMarkers, false);
  assert.ok(keys.has('Ctrl+F7'));
  await run('location.hash = "#/default_config/settings"');
  await waitFor('document.querySelector(".shortcut-settings input")?.value === ""');
  await bind('Ctrl+F7');
  await waitFor('document.querySelector(".shortcut-settings").innerText.includes("已被占用")');
  await checkAttention(shortcutMarkers, true);
  await bind('Alt+F6');
  await checkAttention(shortcutMarkers, false);
  await bind('Alt+F9');
  assert.deepEqual([...keys.keys()], ['Ctrl+F7', 'Alt+F9']);
  await run('document.querySelector(".shortcut-settings .body button:not(.primary)").click()');
  await waitFor('document.querySelector(".shortcut-settings input")?.value === ""');
  assert.deepEqual([...keys.keys()], ['Ctrl+F7']);
  const trace = async () => (await fetch(url + '/fixture-trace')).json();
  const old = keys.get('Ctrl+F7');
  const pending = old();
  await accepted;
  const started = (await trace()).states.account;
  assert.equal(started.running, true);
  await run('location.hash = "#/account/settings"');
  await waitFor('document.querySelector(".shortcut-settings input")?.value === "Ctrl+F7"');
  await bind('Alt+F8');
  await run('location.hash = "#/default_config/settings"');
  await waitFor('document.querySelector(".shortcut-settings input")?.value === ""');
  await bind('Ctrl+F7');
  const current = keys.get('Ctrl+F7');
  // Cross the repeat threshold while the original acknowledgement is withheld.
  await sleep(1350);
  for (let i = 0; i < 12; i++) {
    await run(i % 2 ? 'location.hash = "#/default_config/settings"' : 'location.hash = "#/account/home"');
    await Promise.all([old(), current(), keys.get('Alt+F8')()]);
  }
  window.destroy();
  createDesktopWindow();
  await window.loadURL(url + '/#/default_config/settings');
  await waitFor('document.querySelector(".shortcut-settings input")?.value === "Ctrl+F7"');
  await Promise.all([old(), current()]);
  const during = await trace();
  assert.deepEqual(during.starts, [{ dir: 'account', mode: 'scheduler', run_id: started.run_id }]);
  assert.equal(during.states.account.running, true);
  assert.equal(during.states.default_config.running, false);
  assert.equal(during.peak, 1);
  release();
  await pending;
  await Promise.all([old(), current()]);
  assert.equal((await trace()).starts.length, 1);
  window.destroy();
  async function waitStopped(dir, runId) {
    for (let n = 0; n < 100; n++) {
      const status = await trace();
      const state = status.states[dir];
      if (!state.running && !status.alive[dir]) {
        assert.equal(state.exit_code, 130);
        assert.equal(state.run_id, runId);
        return state;
      }
      await sleep(20);
    }
    throw new Error('Stop timed out');
  }
  await sleep(1350);
  await keys.get('Alt+F8')();
  const stopped = await waitStopped('account', started.run_id);
  await old();
  await current();
  const second = await trace();
  assert.deepEqual(second.starts.map(row => row.dir), ['account', 'default_config']);
  assert.equal(second.states.default_config.running, true);
  assert.equal(second.states.default_config.mode, 'scheduler');
  assert.notEqual(second.states.default_config.run_id, started.run_id);
  assert.equal(second.peak, 1);
  await sleep(1350);
  await current();
  await waitStopped('default_config', second.states.default_config.run_id);
  // Simulate a packet arriving after the client saw a timeout, including the
  // real authenticated settlement request and a subsequent valid press.
  expectedTimeout = true;
  await keys.get('Alt+F8')();
  expectedTimeout = false;
  assert.equal(failures, 1);
  const late = await fetch(url + '/api/desktop-shortcuts', { method: 'POST',
    headers: { 'X-Yab-Desktop-Token': 'fixture-only' }, body: JSON.stringify(timedOut) });
  assert.equal(late.status, 409);
  assert.equal((await trace()).starts.length, 2);
  await sleep(1350);
  await keys.get('Alt+F8')();
  const recovered = await trace();
  assert.deepEqual(recovered.starts.map(row => row.dir), ['account', 'default_config', 'account']);
  assert.equal(recovered.peak, 1);
  await sleep(1350);
  await keys.get('Alt+F8')();
  await waitStopped('account', recovered.states.account.run_id);
  // A request can finish while the old registration is still delivering repeats.
  createDesktopWindow();
  await window.loadURL(url + '/#/account/settings');
  async function page(dir, key) {
    await run('location.hash = "#/' + dir + '/settings"');
    await waitFor('document.querySelector(".shortcut-settings input:enabled")?.value === ' + JSON.stringify(key));
  }
  await page('account', 'Alt+F8');
  const stages = {};
  async function observe(name, count, a, b = false) {
    const row = stages[name] = await trace();
    assert.equal(row.starts.length, count, name + ' ' + JSON.stringify(row));
    assert.equal(row.peak, 1, name);
    for (const [dir, active] of [['account', a], ['default_config', b]]) {
      assert.equal(row.states[dir].running, active, name);
      assert.equal(row.alive[dir], active, name);
      if (active) assert.equal(row.states[dir].run_id, row.starts.at(-1).run_id);
    }
    return row;
  }
  let unblock;
  const startGate = new Promise(resolve => { startSeen = resolve; });
  holdStart = new Promise(resolve => { unblock = resolve; });
  await sleep(1400);
  const former = keys.get('Alt+F8'), request = former();
  await startGate;
  await bind('Alt+F5');
  await page('default_config', 'Ctrl+F7');
  await bind('Alt+F8');
  for (let i = 0; i < 42; i++) { await sleep(41); await former(); }
  const held = await observe('oldOnly', 4, true);
  unblock();
  await request;
  holdStart = null;
  for (let i = 0; i < 43; i++) { await sleep(41); await former(); }
  await observe('retiredAfterReply', 4, true);
  await sleep(41);
  await keys.get('Alt+F8')();
  await observe('afterHandoff', 4, true);

  // The stop command returns before the original worker is allowed to finish.
  await fetch(url + '/fixture-exit/hold');
  await keys.get('Alt+F5')();
  await page('account', 'Alt+F5');
  await bind('Ctrl+F9');
  await page('default_config', 'Alt+F8');
  await bind('Alt+F5');
  await sleep(1450);
  await keys.get('Alt+F5')();
  const retiring = await observe('stopAcknowledged', 4, true);
  assert.equal(retiring.states.account.current, '正在停止');
  await fetch(url + '/fixture-exit/release');
  await waitStopped('account', held.states.account.run_id);
  await observe('threadExited', 4, false);
  await sleep(1400);
  await keys.get('Alt+F5')();
  const next = await observe('newTarget', 5, false, true);
  await sleep(1400);
  await keys.get('Alt+F5')();
  await waitStopped('default_config', next.states.default_config.run_id);

  await page('account', 'Ctrl+F9');
  let previous = 'Ctrl+F9';
  for (const [first, key, count] of [[false, 'Ctrl+F3', 5], [true, 'Ctrl+F4', 7]]) {
    commandFirst = first;
    expectedTimeout = rejectFence = true;
    await sleep(1400);
    await keys.get(previous)();
    await bind(key);
    const press = keys.get(key);
    for (let i = 0; i < 37; i++) { await press(); await sleep(41); }
    await observe(key + '-blocked', count, first);
    rejectFence = expectedTimeout = false;
    control.poll();
    for (let i = 0; i < 12; i++) { await sleep(41); await press(); }
    const after = await observe(key + '-held', count, first);
    const replay = await fetch(url + '/api/desktop-shortcuts', { method: 'POST',
      headers: { 'X-Yab-Desktop-Token': 'fixture-only' }, body: JSON.stringify(timedOut) });
    assert.equal(replay.status, 409);
    await sleep(1400);
    await press();
    if (first) await waitStopped('account', after.states.account.run_id);
    else {
      const fresh = await observe('legalRestart', 6, true);
      await sleep(1400);
      await press();
      await waitStopped('account', fresh.states.account.run_id);
    }
    previous = key;
  }
  await observe('finished', 7, false);
  // Reverse the original order. The callback has already returned when
  // settings retire its registration. Keep sending only the old callback.
  await page('account', previous);
  await sleep(1400);
  const original = keys.get(previous);
  await original();
  const acknowledged = await observe('replyFirst', 8, true);
  const oldRepeats = setInterval(() => { void original(); }, 41);
  try {
    await bind('Alt+F6');
    await page('default_config', 'Alt+F5');
    await bind(previous);
  } finally {
    clearInterval(oldRepeats);
  }
  for (let i = 0; i < 43; i++) { await sleep(41); await original(); }
  await observe('replyFirstRetired', 8, true);
  await sleep(41);
  await keys.get(previous)();
  await observe('replyFirstCurrent', 8, true);
  await keys.get('Alt+F6')();
  await waitStopped('account', acknowledged.states.account.run_id);
  await sleep(1400);
  await original();
  await keys.get(previous)();
  const legal = await observe('replyFirstRestart', 9, false, true);
  await sleep(1400);
  await keys.get(previous)();
  await waitStopped('default_config', legal.states.default_config.run_id);
  await observe('allExited', 9, false);
  for (const text of outputs) {
    assert.doesNotMatch(text, /Lm6pq|m6pqR7Q|demo-9|Bx93/);
    assert.ok(text.includes('完整 [***]') && text.includes('重叠 [***]'));
    assert.ok(text.includes('[***] 词尾 [***]'));
    assert.equal(text.split('[***] 后缀 [***]').length - 1, 7);
  }
  assert.equal(failures, 3);
  control.close();
  assert.equal(keys.size, 0);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(scratch, 'result.json'), JSON.stringify({ measurements, stages, mockDeliveries: 2,
    handoff: { during: during.starts, starts: second.starts, peak: second.peak,
      afterTimeout: recovered.starts, lateStatus: late.status, finalPeak: recovered.peak },
    upstream, filteredExport: true, browserFallback: true, mockHotkey: true, exitCode: stopped.exit_code }, null, 2));
  console.log('PUSH_SETTINGS_OK ' + JSON.stringify(measurements));
}

main().then(() => {
  backend?.kill();
  window?.destroy();
  app.exit(0);
}).catch(error => {
  console.error(error);
  console.error('Notification backend: ' + logs);
  backend?.kill();
  window?.destroy();
  app.exit(1);
});
