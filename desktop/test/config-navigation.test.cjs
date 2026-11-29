'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { prepareBuildInput } = require('../build-inputs.cjs');

const root = path.resolve(__dirname, '../..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function checkNavigation() {
  const { app, BrowserWindow } = require('electron');
  const scratch = process.env.YAB_NAV_TEST_DATA;
  app.setPath('userData', path.join(scratch, 'browser'));
  let backend;
  let window;
  let logs = '';
  try {
    await app.whenReady();
    const url = await new Promise((resolve, reject) => {
      // Reuse the isolated two-profile service; all tasks are simulated.
      backend = spawn(path.join(root, '.venv/Scripts/python.exe'),
        ['-B', path.join(root, 'develop_tools/test/backend_recovery_server.py'), scratch, '0'],
        { cwd: root, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
      for (const stream of [backend.stdout, backend.stderr]) stream.on('data', data => {
        logs += data.toString();
        const match = logs.match(/RECOVERY_UI_URL=(http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
      backend.once('error', reject);
      backend.once('exit', code => reject(new Error(`Fixture exited ${code}: ${logs}`)));
    });
    const errors = [];
    async function open(fragment = '') {
      const previous = window;
      window = new BrowserWindow({ show: false, width: 1280, height: 800,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
          offscreen: true, backgroundThrottling: false } });
      window.webContents.on('console-message', ({ level, message }) => {
        if (level === 'error') errors.push(message);
      });
      previous?.destroy();
      await window.loadURL(`${url}/${fragment}`);
    }
    const run = (source, userGesture = false) => window.webContents.executeJavaScript(source, userGesture);
    async function until(source) {
      for (let count = 0; count < 150; count++) {
        if (await run(source)) return;
        await sleep(30);
      }
      throw new Error(`UI timed out: ${source}\n${await run('document.body.innerText')}\n${errors.join('\n')}\n${logs}`);
    }
    async function click(selector) {
      await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    }
    async function selectProfile(dir) {
      await run(`(() => { const select = document.querySelector('.cfg-block select'); select.value = ${JSON.stringify(dir)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    }
    async function profileFiles() {
      const result = {};
      for (const dir of ['account', 'second']) {
        for (const name of ['config.json', 'event.json', 'switch.json']) {
          result[`${dir}/${name}`] = await fs.readFile(path.join(scratch, 'config', dir, name), 'utf8');
        }
      }
      return result;
    }

    await open();
    await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
    await open('#/second/home');
    await until('document.querySelector(".cfg-block select")?.value === "second" && document.querySelector(".run-toggle")?.textContent.trim() === "停止"');
    const assetToggleRect = 'document.querySelector(".asset-toggle").getBoundingClientRect()';
    const logTop = 'document.querySelector(".log-card").getBoundingClientRect().top';
    const { x, y, width, height } = await run(`${assetToggleRect}.toJSON()`);
    const toggleAtOriginalPoint = `document.elementFromPoint(${x + width / 2}, ${y + height / 2})?.closest('.asset-toggle')`;
    assert.equal(await run(`(() => {
      const control = document.querySelector('.run-card').getBoundingClientRect();
      const assets = document.querySelector('.assets').getBoundingClientRect();
      return control.bottom <= assets.top && assets.bottom <= ${logTop};
    })()`), true, 'resources sit between the task controls and the log');
    const expandedLogTop = await run(logTop);
    await run(`${toggleAtOriginalPoint}.click()`);
    await until('!document.querySelector(".assets")');
    assert.ok(await run(logTop) < expandedLogTop, 'hiding resources returns space to the log');
    assert.equal(await run(`${assetToggleRect}.top`), y, 'the toggle stays in place');
    await run(`${toggleAtOriginalPoint}.click()`);
    await until('document.querySelector(".asset-toggle").getAttribute("aria-expanded") === "true" && !!document.querySelector(".assets")');
    assert.equal(await run(`${assetToggleRect}.top`), y);
    const before = await profileFiles();
    for (const page of ['home', 'schedule', 'config', 'settings', 'advanced']) {
      await click('.global-nav a[href="#/update"]');
      await until('location.hash === "#/update" && !document.querySelector(".run-toggle")');
      assert.equal(await run('document.querySelector(".cfg-block select").value'), 'second');
      assert.equal(await run('document.querySelector(".cfg-btns")'), null);
      await click('.cfg-toggle');
      assert.equal(await run('document.querySelector(".cfg-btns button:nth-child(2)").disabled'), false);
      await run('document.querySelector(".cfg-toggle").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
      await until('!document.querySelector(".cfg-btns")');
      const selector = `.nav a[href="#/second/${page}"]`;
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await click(selector);
      await until(`location.hash === "#/second/${page}" && !!document.querySelector(".nav a.active")`);
    }
    assert.deepEqual(await profileFiles(), before, 'Navigation must not rewrite profile files');

    await click('.nav a[href="#/second/schedule"]');
    await until('document.querySelectorAll(".editor-toggle").length > 1');
    window.webContents.debugger.attach('1.3');
    const key = (key, windowsVirtualKeyCode) => window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown', key, windowsVirtualKeyCode,
    });
    const openPicker = async selector => {
      const select = 'document.querySelector(' + JSON.stringify(selector) + ')';
      const styles = await run(`(() => {
        const select = ${select};
        const picker = getComputedStyle(select, '::picker(select)');
        return { appearance: getComputedStyle(select).appearance, radius: picker.borderRadius,
          background: picker.backgroundColor, optionHeight: getComputedStyle(select.options[0]).minBlockSize };
      })()`);
      assert.deepEqual(styles, { appearance: 'base-select', radius: '8px', background: 'rgb(29, 33, 43)', optionHeight: '34px' });
      await run(select + '.focus(); ' + select + '.showPicker()', true);
      await until(select + '.matches(":open")');
      return select;
    };
    const motion = value => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    await motion('no-preference');
    await click('.editor-toggle');
    await until('document.querySelector(".editor-motion")?.getAnimations().length > 0');
    await click('tbody tr:has(.editor-toggle[aria-expanded=false]) .editor-toggle');
    await until('document.querySelectorAll(".editor-motion").length === 1');
    assert.equal(await run('document.querySelector(".editor-toggle[aria-expanded=true]").closest("tr").nextElementSibling.querySelector(".editor-motion")?.id === document.querySelector(".editor-toggle[aria-expanded=true]").getAttribute("aria-controls")'), true);
    await click('.editor-foot button:last-child');
    await until('!document.querySelector(".editor-motion")');
    await motion('reduce');
    await click('.editor-toggle');
    await until('!!document.querySelector(".editor-motion")');
    assert.equal(await run('document.querySelector(".editor-motion").getAnimations().length'), 0);
    await click('.editor-toggle');
    await until('!document.querySelector(".editor-motion")');
    await motion('no-preference');

    await click('.nav a[href="#/second/settings"]');
    await until('document.querySelector("#profile-settings")?.offsetWidth > 0');
    assert.equal(await run('document.querySelector("#task-settings").offsetWidth'), 0);
    const checkActiveTab = async id => {
      await until(`document.activeElement?.id === "${id}-tab" && document.getElementById("${id}")?.offsetWidth > 0`);
      assert.deepEqual(await run(`Array.from(document.querySelectorAll('[role=tab][tabindex="0"]'), tab => [
        tab.id, tab.getAttribute('aria-selected'),
        document.getElementById(tab.getAttribute('aria-controls'))?.getAttribute('aria-labelledby'),
      ])`), [[id + '-tab', 'true', id + '-tab']]);
    };
    await run('document.querySelector("#profile-settings-tab").focus()');
    await key('ArrowRight', 39);
    await checkActiveTab('push-settings');
    await key('End', 35);
    await checkActiveTab('global-settings');
    await key('ArrowRight', 39);
    await checkActiveTab('profile-settings');
    await key('ArrowLeft', 37);
    await checkActiveTab('global-settings');
    await key('Home', 36);
    await checkActiveTab('profile-settings');
    await click('[aria-controls=task-settings]');
    await until('document.querySelector("#task-settings")?.offsetWidth > 0');
    assert.equal(await run('document.querySelector("#profile-settings").offsetWidth'), 0);
    await click('#task-settings .head');
    await until('document.querySelector("#task-settings .body")?.getAnimations().length > 0');
    await click('#task-settings .head');
    await until('!document.querySelector("#task-settings .body")');

    await click('.cfg-toggle');
    await click('.cfg-btns button:nth-child(2)');
    await until('document.activeElement?.matches("dialog[open] input")');
    assert.equal(await run(`(() => {
      const dialog = document.querySelector('dialog[open]');
      document.querySelector('.cfg-toggle').focus();
      return dialog.matches(':modal') && dialog.contains(document.activeElement)
        && document.getElementById(dialog.getAttribute('aria-labelledby')).textContent.includes('重命名');
    })()`), true);
    await key('Escape', 27);
    await until('!document.querySelector("dialog[open]") && document.activeElement?.matches(".cfg-toggle")');
    await click('.cfg-toggle');
    await click('.cfg-btns button:last-child');
    await until('document.activeElement?.matches("dialog[open] button[type=button]")');
    await click('dialog[open] button[type=button]');
    await until('!document.querySelector("dialog[open]") && document.activeElement?.matches(".cfg-toggle")');

    await click('.nav a[href="#/second/config"]');
    await until('document.querySelector("#config-daily")?.offsetWidth > 0');
    for (const [id, expected] of [
      ['config-daily', ['咖啡厅', '日程', '自动制造', '自动清好友白名单']],
      ['config-shops', ['商店购买', '竞技场商店购买']],
      ['config-sweep', ['主线清除体力', '扫荡及购买券设置']],
      ['config-battle', ['竞技场', '总力战', '战术综合测试']],
    ]) {
      await click('[aria-controls=' + id + ']');
      assert.deepEqual(await run('Array.from(document.querySelectorAll(".config-page [role=tabpanel]:not([hidden]) .head .name"), item => item.textContent)'), expected);
    }
    assert.equal(await run(`(() => {
      const input = document.querySelector('#config-battle .form-field input[type=number]');
      return input ? !!input.labels?.length : !!document.querySelector('#config-daily .form-field select')?.labels?.length;
    })()`), true);
    await click('[aria-controls=config-sweep]');
    for (const width of [1280, 520, 360]) {
      window.setSize(width, 800);
      await sleep(50);
      assert.equal(await run(`(() => {
        const page = document.querySelector('.config-page');
        const selects = Array.from(document.querySelectorAll('#config-sweep .add-row select')).slice(0, 3);
        const bounds = selects.map(select => select.getBoundingClientRect());
        return bounds.length === 3 && bounds.every(rect => rect.top === bounds[0].top && rect.width >= 48)
          && page.scrollWidth <= page.clientWidth;
      })()`), true);
    }
    window.setSize(1280, 800);
    await sleep(50);
    const language = await openPicker('.lang-select');
    assert.equal(await run(`(() => {
      const select = ${language};
      return select.options[0].getBoundingClientRect().bottom <= select.getBoundingClientRect().top;
    })()`), true, 'the language menu must fit above the selector near the bottom of the window');
    await key('Escape', 27);
    await until('!' + language + '.matches(":open")');

    // Changing the selector on the global page explicitly selects that profile.
    await click('.global-nav a[href="#/update"]');
    await until('location.hash === "#/update"');
    await openPicker('.cfg-block select');
    await key('ArrowUp', 38);
    await key('Enter', 13);
    window.webContents.debugger.detach();
    await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
    await click('.global-nav a[href="#/update"]');
    await until('location.hash === "#/update"');
    assert.equal(await run('document.querySelector(".cfg-block select").value'), 'account');
    await selectProfile('second');
    await until('location.hash === "#/second/home" && !!document.querySelector(".run-toggle")');

    await open();
    await until('location.hash === "#/second/home" && document.querySelector(".cfg-block select")?.value === "second"');
    await open('#/update');
    await until('document.querySelector(".cfg-block select")?.value === "second"');
    await open('#/missing/home');
    await until('location.hash === "#/second/home"');

    await run('localStorage.setItem("baas.lastConfigDir", "missing")');
    await open();
    await until('location.hash === "#/account/home" && document.querySelector(".cfg-block select")?.value === "account"');
    assert.deepEqual(await profileFiles(), before);
    assert.deepEqual(errors, []);
    console.log('CONFIG_NAVIGATION_OK');
    return 0;
  } catch (error) {
    console.error(error);
    return 1;
  } finally {
    backend?.kill();
    window?.destroy();
  }
}

if (process.versions.electron) {
  checkNavigation().then(code => require('electron').app.exit(code));
} else {
  const test = require('node:test');
  const newTestDirectory = require('./output.cjs').testDirectories();
  test('global navigation retains the selected profile without rewriting its files', { timeout: 60000 }, async () => {
    const scratch = await newTestDirectory('config-navigation-');
    const frontend = await prepareBuildInput('frontend');
    const env = { ...process.env, YAB_NAV_TEST_DATA: scratch, YAB_RECOVERY_TEST_FRONTEND: frontend };
    for (const name of ['ELECTRON_RUN_AS_NODE', 'YAB_CONFIG_DIR', 'YAB_DATA_DIR', 'BAAS_WEBUI_TOKEN']) delete env[name];
    const result = await new Promise((resolve, reject) => {
      const child = spawn(require('electron'), [__filename], { env, windowsHide: true });
      let logs = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { logs += data.toString(); });
      const watchdog = setTimeout(() => { child.kill(); reject(new Error('Navigation UI timed out: ' + logs)); }, 55000);
      child.once('error', error => { clearTimeout(watchdog); reject(error); });
      child.once('exit', code => { clearTimeout(watchdog); resolve({ code, logs }); });
    });
    assert.equal(result.code, 0, result.logs);
    assert.match(result.logs, /CONFIG_NAVIGATION_OK/);
  });
}
