'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app, BrowserWindow } = require('electron');

const root = path.resolve(__dirname, '../..');
const scratch = process.env.YAB_PUSH_TEST_DATA;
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
      { cwd: root, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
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
  const saveSelector = '.settings-page .section-header button[type="submit"]';
  const save = () => run('document.querySelector(' + JSON.stringify(saveSelector) + ').click()');
  const saveDisabled = 'document.querySelector(' + JSON.stringify(saveSelector) + ').disabled';
  const section = id => run('document.querySelector("[aria-controls=' + id + ']").click()');

  await window.loadURL(`${url}/#/account/settings`);
  await section('push-settings');
  await waitFor('Array.from(document.querySelector("#push-provider-0")?.options ?? []).some(option => option.value === "system")');
  assert.equal(await run('document.querySelector("#push-0-token").value'), 'offline-ui-token');
  assert.equal(await run('document.querySelector("#push-proxy-0").value'), 'http://127.0.0.1:1080');
  await click('添加渠道');
  await input('#push-provider-1', 'lark', 'change');
  await input('#push-1-webhook', 'https://notify.invalid/offline-hook');
  // Test and save both use the visible draft, without sending outside the fixture.
  await run('document.querySelectorAll(".push-channel")[1].querySelector(":scope > button").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("推送成功"))');
  assert.equal(JSON.parse(await fs.readFile(path.join(scratch, 'deliveries.json'), 'utf8')).length, 1);
  assert.equal((await saved()).length, 1, 'testing a draft must not save it');
  const oldPort = (await savedProfile()).adbPort;
  await section('profile-settings');
  await input('#adbPort', '6550');
  assert.equal((await savedProfile()).adbPort, oldPort, 'editing a field keeps the saved profile intact');
  await section('global-settings');
  await waitFor('document.querySelector("#web-listen-port").matches(":enabled")');
  assert.equal(await run(saveDisabled), true, 'profile edits do not belong to the global section');
  await input('#web-listen-port', '24467');

  await run('location.hash = "#/account/home"');
  await waitFor('!document.querySelector(".settings-page")');
  assert.equal((await saved()).length, 1, 'leaving settings does not save the draft');
  assert.equal((await savedProfile()).adbPort, oldPort);
  await run('history.back()');
  await waitFor('document.querySelector("#adbPort")?.value === "6550"');
  await section('push-settings');
  assert.equal(await run('document.querySelector("#push-1-webhook")?.value'), 'https://notify.invalid/offline-hook');
  await section('global-settings');
  await waitFor('document.querySelector("#web-listen-port").matches(":enabled")');
  assert.equal(await run('document.querySelector("#web-listen-port").value'), '24467');
  await save();
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("设置已保存"))');
  assert.equal(JSON.parse(await fs.readFile(path.join(scratch, 'config/webui.json'), 'utf8')).port, 24467);
  assert.equal((await savedProfile()).adbPort, oldPort);
  assert.equal(await run('getComputedStyle(document.querySelector(".address a")).textDecorationLine'), 'none');
  await run('navigator.clipboard.writeText = async text => { window.copiedAddress = text; }; document.querySelector(".address .copy").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("已复制地址"))');
  assert.equal(await run('window.copiedAddress'), url);
  await section('profile-settings');
  assert.equal(await run('document.querySelector("#adbPort").value'), '6550');
  await save();
  await waitFor('document.querySelector(".settings-page .section-header [role=status]").textContent === ""');
  assert.equal((await saved()).length, 2);
  assert.equal(String((await savedProfile()).adbPort), '6550');

  // Invalid JSON leaves the whole profile unchanged, including other edited fields.
  await section('push-settings');
  window.webContents.debugger.attach('1.3');
  const motion = value => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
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
  window.webContents.debugger.detach();
  await input('.push-channel .extra-content textarea', '{');
  await section('profile-settings');
  await input('#adbPort', '6551');
  await save();
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("有效的 JSON"))');
  assert.equal((await saved()).length, 2);
  assert.equal(String((await savedProfile()).adbPort), '6550');
  await section('push-settings');
  await input('.push-channel .extra-content textarea', '{}');
  await save();
  await waitFor('document.querySelector(".settings-page .section-header [role=status]").textContent === ""');

  // Native notifications have no credential or proxy controls. Test a disabled
  // draft with the task triggers still off, and preserve it across a reload.
  await click('添加渠道');
  await input('#push-proxy-2', 'http://127.0.0.1:1080');
  await input('#push-provider-2', 'system', 'change');
  assert.equal(await run('document.querySelectorAll(".push-channel")[2].querySelectorAll("input, textarea").length'), 0);
  assert.equal(await run('document.querySelector("#push-proxy-2")'), null);
  await run('document.querySelectorAll(".push-channel")[2].querySelector(".channel-head [role=switch]").click()');
  await run('document.querySelectorAll(".push-channel")[2].querySelector(":scope > button").click()');
  await waitFor('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("已提交系统通知"))');
  const deliveries = JSON.parse(await fs.readFile(path.join(scratch, 'deliveries.json'), 'utf8'));
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[1].method, 'system');
  assert.equal(deliveries[1].app_id, 'YAB');
  assert.equal((await saved()).length, 2, 'testing a system draft must not save it');
  await save();
  await waitFor('document.querySelector(".settings-page .section-header [role=status]").textContent === ""');
  assert.deepEqual((await saved())[2], { provider: 'system', enabled: false, params: {}, proxy: '' });
  await window.webContents.reload();
  await waitFor('document.querySelector("#push-provider-2")?.value === "system"');
  assert.equal(await run('document.querySelectorAll(".push-channel")[2].querySelector(".channel-head [role=switch]").getAttribute("aria-checked")'), 'false');

  await section('push-settings');
  const measurements = [];
  for (const width of [1440, 900, 520, 360]) {
    window.setSize(width, 1000);
    await sleep(100);
    const measured = await run(`(() => {
      const card = document.querySelector('.push-settings');
      const rect = card.getBoundingClientRect();
      const controls = [...card.querySelectorAll('input, select, textarea')].filter(item => item.getBoundingClientRect().width);
      const page = document.querySelector('.settings-page');
      const nav = document.querySelector('.settings-page [role=tablist]');
      return { width: innerWidth, cardWidth: rect.width, overflow: card.scrollWidth - card.clientWidth,
        pageOverflow: page.scrollWidth - page.clientWidth,
        sectionVisible: rect.width > 0 && nav.scrollWidth <= nav.clientWidth,
        controlsContained: controls.every(item => { const bounds = item.getBoundingClientRect(); return bounds.left >= rect.left && bounds.right <= rect.right + 1; }) };
    })()`);
    assert.ok(measured.overflow <= 1 && measured.pageOverflow <= 1, JSON.stringify(measured));
    assert.ok(measured.sectionVisible && measured.cardWidth <= 800, JSON.stringify(measured));
    assert.ok(measured.controlsContained, JSON.stringify(measured));
    measurements.push(measured);
  }

  await click('移除渠道');
  await click('移除渠道');
  await click('移除渠道');
  await save();
  await waitFor('document.querySelector(".settings-page .section-header [role=status]").textContent === ""');
  assert.deepEqual(await saved(), []);
  await window.webContents.reload();
  await waitFor('document.querySelector(".push-settings .empty")?.textContent.includes("尚未配置推送渠道")');
  assert.equal(await run('document.querySelectorAll(".push-channel").length'), 0);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(scratch, 'result.json'), JSON.stringify({ measurements, mockDeliveries: 2 }, null, 2));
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
