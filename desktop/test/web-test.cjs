'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { prepareBuildInput } = require('../build-inputs.cjs');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { setTimeout: sleep } = require('node:timers/promises');

const root = path.resolve(__dirname, '../..');
const newTestDirectory = !process.versions.electron && require('./output.cjs').testDirectories(['*.png']);
let frontend;

// Node owns both processes so a failed renderer or timeout cannot orphan the service.
async function serve(scratch, env, signal) {
  frontend ??= prepareBuildInput('frontend');
  env.YAB_RECOVERY_TEST_FRONTEND = await frontend;
  await fs.cp(path.join(root, 'src/descriptions'), path.join(scratch, 'src/descriptions'), { recursive: true });
  const python = env.BAAS_PYTHON || path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const backend = spawn(python, ['-B', path.join(root, 'develop_tools/test/backend_recovery_server.py'), scratch, '0'],
    { cwd: root, windowsHide: true, env, signal });
  let logs = '';
  const closed = new Promise(resolve => backend.once('close', resolve));
  const ready = new Promise((resolve, reject) => {
    for (const stream of [backend.stdout, backend.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', text => {
        logs += text;
        const match = logs.match(/RECOVERY_UI_URL=(http:\/\/127\.0\.0\.1:\d+)\s/);
        if (match) resolve(match[1]);
      });
    }
    backend.on('error', reject);
    backend.once('exit', code => reject(new Error('Fixture exited ' + code + ': ' + logs)));
  });
  return { ready, closed, logs: () => logs };
}

async function runCase(entry, name, build, signal) {
  const scratch = await newTestDirectory(name + '-');
  const env = { ...process.env, PYTHONUTF8: '1', YAB_WEB_CASE: name, YAB_WEB_SCRATCH: scratch };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'YAB_CONFIG_DIR', 'YAB_DATA_DIR', 'BAAS_WEBUI_TOKEN']) delete env[key];
  const controller = new AbortController();
  const backend = build ? null : await serve(scratch, env, AbortSignal.any([signal, controller.signal]));
  try {
    env.YAB_WEB_URL = build ? pathToFileURL(await build(scratch)).href : await backend.ready;
    const child = spawn(require('electron'), [entry], { env, windowsHide: true, signal });
    let logs = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', text => { logs += text; });
    }
    const [code] = await once(child, 'close');
    assert.equal(code, 0, logs + (backend?.logs() || ''));
    assert.match(logs, /WEB_CASE_OK/);
    const frames = logs.match(/CALENDAR_FRAMES .*/);
    if (frames) console.log(frames[0]);
  } finally {
    controller.abort();
    await backend?.closed;
  }
}

async function render(check) {
  const { app, BrowserWindow } = require('electron');
  const { YAB_WEB_SCRATCH: scratch, YAB_WEB_URL: url } = process.env;
  app.commandLine.appendSwitch('lang', 'zh-CN');
  app.setPath('userData', path.join(scratch, 'browser'));
  let window;
  try {
    await app.whenReady();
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
      await window.loadURL(url + fragment);
      window.webContents.debugger.attach('1.3');
      return window;
    }
    async function run(source, userGesture = false) {
      try {
        return await window.webContents.executeJavaScript(source, userGesture);
      } catch (error) {
        throw new Error(`Renderer evaluation failed at ${window.webContents.getURL()}`, { cause: error });
      }
    }
    async function until(source) {
      for (let count = 0; count < 150; count++) {
        if (await run(source)) return;
        await sleep(30);
      }
      const focus = await run(`({ tag: document.activeElement.tagName, id: document.activeElement.id,
        top: document.activeElement.getBoundingClientRect().top,
        navigationBottom: document.querySelector('.section-navigation')?.getBoundingClientRect().bottom,
        scroll: document.querySelector('.page-viewport')?.scrollTop })`);
      throw new Error(`UI timed out: ${source}\n${JSON.stringify(focus)}\n${errors.join('\n')}`);
    }
    async function click(selector) {
      await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    }
    async function clickDirectory(label) {
      await run(`[...document.querySelectorAll('.section-directory button')]
        .find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
    }
    async function setViewport(width, height = 800) {
      await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: false });
      await until(`innerWidth === ${width} && innerHeight === ${height}`);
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
    const key = (key, windowsVirtualKeyCode) => window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown', key, windowsVirtualKeyCode, text: key === 'Enter' ? '\r' : undefined,
    });
    const motion = value => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    const hover = (x, y) => window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    async function selectLanguage(label) {
      await click('.language-control');
      await until('!!document.querySelector(".language-menu:popover-open")');
      await run(`Array.from(document.querySelectorAll('.language-menu [role=menuitemradio]')).find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
      await until('!document.querySelector(".language-menu:popover-open")');
    }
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
    await check({ scratch, root, url, BrowserWindow, open, run, until, click, clickDirectory,
      setViewport, selectProfile, profileFiles, key, motion, hover, selectLanguage, openPicker });
    assert.deepEqual(errors, []);
  } finally {
    window?.destroy();
  }
}

// Each named case gets a fresh Chromium profile, fixture directory and loopback port.
function webTest(entry, name, check, build) {
  if (!process.versions.electron) {
    require('node:test')(name, { timeout: 60000 }, t => runCase(entry, name, build, t.signal));
  } else if (process.env.YAB_WEB_CASE === name) {
    const { app } = require('electron');
    render(check).then(() => {
      console.log('WEB_CASE_OK', name);
      app.exit(0);
    }, error => {
      console.error(error);
      app.exit(1);
    });
  }
}

module.exports = { webTest, serve };
