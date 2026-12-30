'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { prepareBuildInput } = require('../build-inputs.cjs');
const { watchConfigWrites } = require('./config-writes.cjs');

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
    await fs.cp(path.join(root, 'src', 'descriptions'), path.join(scratch, 'src', 'descriptions'),
      { recursive: true });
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
    async function clickDirectory(label) {
      await run(`[...document.querySelectorAll('.section-directory button')]
        .find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
    }
    async function setViewport(width, height = 800) {
      await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: false });
      await until(`innerWidth === ${width} && innerHeight === ${height}`);
    }
    async function checkCardScroll(selector, width, height, preference = 'no-preference') {
      const button = selector + ' > .head';
      const pageRef = `document.querySelector('${selector}').closest('.page-viewport')`;
      await motion(preference);
      await setViewport(width, height);
      await until(`${pageRef}.querySelector('[role=tablist]').getAttribute('aria-orientation') === 'horizontal'`);
      const onlyPageScrolls = `document.scrollingElement.scrollHeight === document.scrollingElement.clientHeight
        && document.querySelector('.sidebar').getBoundingClientRect().top === 0`;
      const before = await run(`(() => {
        const page = ${pageRef};
        page.scrollTop = page.scrollHeight - page.clientHeight - 24;
        return page.scrollTop;
      })()`);
      await run(`document.querySelector('${button}').focus({preventScroll: true})`);
      if (preference === 'reduce') await key('Enter', 13);
      else await click(button);
      await until(`(() => {
        const page = ${pageRef};
        const card = document.querySelector('${selector}');
        const body = card.querySelector('.body');
        if (!body || body.getAnimations().length || page.scrollTop <= ${before}) return false;
        const bounds = card.getBoundingClientRect();
        const top = page.querySelector('.section-navigation').getBoundingClientRect().bottom;
        return bounds.top >= top - 1 && (bounds.top <= top + 1 || bounds.bottom <= page.getBoundingClientRect().bottom + 1);
      })()`);
      assert.equal(await run(`document.activeElement === document.querySelector('${button}')`), true);
      assert.equal(await run(onlyPageScrolls), true, `no outer scroll with ${selector} open at ${width}px`);
      await click(button);
      await until(`!document.querySelector('${selector} .body') && Math.abs(${pageRef}.scrollTop - ${before}) <= 1`);
      assert.equal(await run(onlyPageScrolls), true, `no outer scroll after closing ${selector} at ${width}px`);
    }
    async function checkFormLayout(width, hasAuxiliary) {
      await setViewport(width);
      const orientation = width >= 1280 ? 'vertical' : 'horizontal';
      const asideWidth = hasAuxiliary && width >= 1440 ? 280 : 0;
      await until(`document.querySelector('.section-page [role=tablist]')
        ?.getAttribute('aria-orientation') === '${orientation}'`);
      await until(`(document.querySelector('.section-page .section-auxiliary')
        ?.getBoundingClientRect().width ?? 0) === ${asideWidth}`);
      const layout = await run(`(() => {
        const page = document.querySelector('.section-page');
        const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
        const tabs = page.querySelector('[role=tablist]');
        const grid = page.querySelector('.section-layout').getBoundingClientRect();
        const form = page.querySelector('[role=tabpanel]:not([hidden])').getBoundingClientRect();
        const nav = tabs.getBoundingClientRect();
        const aside = page.querySelector('.section-auxiliary')?.getBoundingClientRect();
        return {
          overflow: page.scrollWidth > page.clientWidth,
          orientation: tabs.getAttribute('aria-orientation'),
          leftPadding: grid.left - sidebar.right,
          rightPadding: page.getBoundingClientRect().left + page.clientWidth - grid.right,
          layoutWidth: page.querySelector('.page-layout').offsetWidth,
          formWidth: form.width,
          navWidth: nav.width,
          navBeforeForm: nav.right <= form.left,
          navAboveForm: nav.bottom <= form.top,
          asideWidth: aside?.width ?? 0,
          asideAfterForm: !aside?.width || form.right <= aside.left
        };
      })()`);
      assert.equal(layout.overflow, false);
      assert.ok(layout.leftPadding >= 23 && Math.abs(layout.leftPadding - layout.rightPadding) <= 1);
      assert.ok(layout.layoutWidth <= 1440);
      assert.equal(layout.orientation, orientation);
      assert.ok(layout.formWidth >= 600 && layout.formWidth <= 920);
      if (width >= 1920 && asideWidth) assert.ok(layout.formWidth >= 850);
      assert.equal(width >= 1280 ? layout.navBeforeForm : layout.navAboveForm, true);
      if (width >= 1280) assert.equal(layout.navWidth, 180);
      assert.equal(layout.asideWidth, asideWidth);
      assert.equal(layout.asideAfterForm, true);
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
    window.webContents.debugger.attach('1.3');
    const key = (key, windowsVirtualKeyCode) => window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown', key, windowsVirtualKeyCode, text: key === 'Enter' ? '\r' : undefined,
    });
    const motion = value => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    const hover = (x, y) => window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await until('document.querySelectorAll(".side-indicator[data-tone=ok]").length === 2');
    const [backendDot, ocrDot] = await run(`Array.from(document.querySelectorAll('.status-dot'),
      dot => dot.getBoundingClientRect().toJSON())`);
    assert.equal(backendDot.x, ocrDot.x, 'the status dots share a column');
    assert.ok(backendDot.bottom < ocrDot.top, 'the service status is above the OCR status');
    await hover(backendDot.x + backendDot.width / 2, backendDot.y + backendDot.height / 2);
    await until('document.querySelector(".status-tooltip:popover-open")?.textContent.trim() === "后端服务已连接"');
    assert.equal(await run(`(() => {
      const tip = document.querySelector('.status-tooltip:popover-open').getBoundingClientRect();
      const status = document.querySelector('.side-status').getBoundingClientRect();
      return tip.left >= status.right && tip.right <= innerWidth;
    })()`), true, 'the status tooltip fits beside both indicators');
    await hover(ocrDot.x + ocrDot.width / 2, ocrDot.y + ocrDot.height / 2);
    await until('document.querySelector(".status-tooltip:popover-open")?.textContent.trim() === "OCR已就绪"');
    await hover(0, 0);
    await until('!document.querySelector(".status-tooltip:popover-open")');
    await key('Tab', 9);
    await key('Tab', 9);
    await until('document.querySelector(".status-tooltip:popover-open")?.textContent.trim() === "OCR已就绪"');
    await key('Escape', 27);
    await until('!document.querySelector(".status-tooltip:popover-open")');
    await until('document.querySelector(".home-page .page-layout").getAnimations().length === 0');
    const navTip = `document.querySelector('.popover-surface[role=tooltip]:popover-open')`;
    const originalWidth = await run('innerWidth');
    const originalHeight = await run('innerHeight');
    async function hoverLink(selector) {
      const link = await run(`document.querySelector('${selector}').getBoundingClientRect().toJSON()`);
      await hover(link.x + link.width / 2, link.y + link.height / 2);
      await until(`document.querySelector('${selector}').matches(':hover')`);
    }
    for (const selector of ['.nav a[href$="/advanced"]', '.global-nav a']) {
      await hoverLink(selector);
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      assert.equal(await run('!' + navTip), true, 'visible menu labels need no duplicate tip');
    }
    await setViewport(620);
    await until('!document.querySelector(".nav a span").offsetWidth');
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await hoverLink('.nav a');
    await until(`${navTip}?.textContent === '主页'`);
    await hover(0, 0);
    await until('!' + navTip);
    await run('document.querySelector(".nav a").focus()');
    await key('Tab', 9);
    await until(`${navTip}?.textContent === '调度'`);
    await key('Escape', 27);
    await until('!' + navTip);
    await hoverLink('.global-nav a');
    await until(`${navTip}?.textContent === '更新与帮助'`);
    await setViewport(originalWidth, originalHeight);
    await until(`document.querySelector('.nav a span').offsetWidth && !${navTip}`);
    await hover(0, 0);
    const assetToggleRect = 'document.querySelector(".asset-toggle").getBoundingClientRect()';
    const logTop = 'document.querySelector(".log-card").getBoundingClientRect().top';
    const logBottom = 'document.querySelector(".log-card").getBoundingClientRect().bottom';
    assert.equal(await run(`(() => {
      const layout = document.querySelector('.home-page .page-layout');
      const contentBottom = layout.getBoundingClientRect().bottom - parseFloat(getComputedStyle(layout).paddingBottom);
      return Math.abs(contentBottom - ${logBottom}) < 1 && !layout.querySelector('h1');
    })()`), true, 'the dashboard has no page header and the log fills its remaining height');
    const { x, y, width, height } = await run(`${assetToggleRect}.toJSON()`);
    const toggleAtOriginalPoint = `document.elementFromPoint(${x + width / 2}, ${y + height / 2})?.closest('.asset-toggle')`;
    assert.equal(await run(`(() => {
      const control = document.querySelector('.run-card').getBoundingClientRect();
      const assets = document.querySelector('.assets').getBoundingClientRect();
      return control.bottom <= assets.top && assets.bottom <= ${logTop};
    })()`), true, 'resources sit between the task controls and the log');
    const expandedLogTop = await run(logTop);
    const expandedLogBottom = await run(logBottom);
    await run(`${toggleAtOriginalPoint}.click()`);
    await until('!document.querySelector(".assets")');
    assert.ok(await run(logTop) < expandedLogTop, 'hiding resources returns space to the log');
    assert.equal(await run(logBottom), expandedLogBottom);
    assert.equal(await run(`${assetToggleRect}.top`), y, 'the toggle stays in place');
    await run(`${toggleAtOriginalPoint}.click()`);
    await until('document.querySelector(".asset-toggle").getAttribute("aria-expanded") === "true" && !!document.querySelector(".assets")');
    assert.equal(await run(`${assetToggleRect}.top`), y);
    const before = await profileFiles();
    for (const page of ['home', 'schedule', 'config', 'settings', 'advanced']) {
      await click('.global-nav a[href="#/update"]');
      await until('location.hash === "#/update" && !document.querySelector(".run-toggle")');
      assert.equal(await run('document.querySelector(".cfg-block select").value'), 'second');
      assert.equal(await run('document.querySelector(".cfg-btns:popover-open")'), null);
      await click('.cfg-toggle');
      assert.equal(await run('document.querySelector(".cfg-btns:popover-open button:nth-child(2)").disabled'), false);
      await click('.cfg-toggle');
      await until('!document.querySelector(".cfg-btns:popover-open")');
      const selector = `.nav a[href="#/second/${page}"]`;
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await click(selector);
      await until(`location.hash === "#/second/${page}" && !!document.querySelector(".nav a.active")`);
    }
    assert.deepEqual(await profileFiles(), before, 'Navigation must not rewrite profile files');
    const advancedWidth = await run('document.querySelector(".advanced-page .page-layout").offsetWidth');
    assert.equal(await run('document.querySelector(".advanced-page h1").textContent'), '高级');
    assert.equal(await run('document.querySelector(".adv-tools input").placeholder'), '搜索键名…');
    await run(`(() => {
      const search = document.querySelector('.adv-tools input');
      search.value = 'no-such-key-1234';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until('!!document.querySelector(".advanced-page .empty button")');
    await click('.advanced-page .empty button');
    await until('document.activeElement.matches(".adv-tools input") && !document.activeElement.value && !!document.querySelector(".adv-row")');
    const advancedControls = `(() => {
      const rows = [...document.querySelectorAll('.adv-row')];
      const switches = rows.filter(row => row.querySelector('[role=switch]'));
      const edge = rows.find(row => row.querySelector('input')).querySelector('input').getBoundingClientRect().right;
      return rows.every(row => row.querySelector('label')?.control === row.querySelector('input, textarea, [role=switch]'))
        && switches.length > 0 && switches.every(row => {
          const toggle = row.querySelector('[role=switch]').getBoundingClientRect();
          return Math.abs(toggle.right - edge) <= 1 && row.querySelector('.k').getBoundingClientRect().right < toggle.left;
        });
    })()`;
    await setViewport(1920);
    assert.equal(await run(advancedControls), true, 'advanced fields are labelled and switches align on wide screens');
    assert.equal(await run(`(() => {
      const page = document.querySelector('.advanced-page .page-layout');
      const row = [...page.querySelectorAll('.adv-row')].find(item => item.querySelector('textarea'));
      const name = row.querySelector('.k').getBoundingClientRect();
      const value = row.querySelector('.v').getBoundingClientRect();
      return page.offsetWidth === 1440 && Math.abs(name.width / (name.width + value.width) - 0.38) < 0.02
        && row.querySelector('textarea').getBoundingClientRect().width > 650;
    })()`), true);
    await setViewport(360, 640);
    assert.equal(await run(advancedControls), true, 'long advanced keys leave room for their switches');
    assert.equal(await run(`(() => {
      const page = document.querySelector('.advanced-page');
      const row = [...page.querySelectorAll('.adv-row')].find(item => item.textContent.includes('create_phase_1_select_item_rule'));
      const type = row.querySelector('.type');
      return type.textContent === 'str' && getComputedStyle(type).whiteSpace === 'nowrap'
        && row.querySelector('.k').getBoundingClientRect().bottom <= row.querySelector('.v').getBoundingClientRect().top
        && page.scrollWidth <= page.clientWidth;
    })()`), true);
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');

    await motion('no-preference');
    await click('.global-nav a[href="#/update"]');
    await until('document.querySelector(".update-page .page-layout")?.getAnimations().some(animation => animation.animationName.endsWith("page-enter"))');
    await until('!!document.querySelector(".doc-frame") && !!document.querySelector(".version-bar .upstream a")');
    assert.equal(await run('document.querySelector(".update-page h1").textContent'), '更新与帮助');
    assert.equal(await run('document.querySelector(".web-update .hint").textContent.includes("setup.toml")'), true);
    assert.equal(await run('document.querySelector("#upd-repo")'), null);
    assert.ok(await run('document.querySelector(".update-page .page-layout").offsetWidth') >= advancedWidth);
    assert.equal(await run(`(() => {
      const first = document.querySelector('.help-files button');
      return first.getAttribute('aria-current') === 'true' && document.querySelector('.doc-frame').title === first.textContent.trim();
    })()`), true, 'opening Help selects the first document');
    assert.equal(await run('document.querySelector(".help-languages")'), null);
    async function selectLanguage(label) {
      await click('.language-control');
      await until('!!document.querySelector(".language-menu:popover-open")');
      await run(`Array.from(document.querySelectorAll('.language-menu [role=menuitemradio]')).find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
      await until('!document.querySelector(".language-menu:popover-open")');
    }
    await selectLanguage('日本語');
    await until('document.querySelector(".update-page h1")?.textContent === "更新とヘルプ"');
    await selectLanguage('English');
    await until(`document.querySelector('.doc-frame')?.title === 'Auto clear mainline plot settings'`);
    await selectLanguage('简体中文');
    await until('document.querySelector(".update-page h1")?.textContent === "更新与帮助" && document.querySelector(".doc-frame")?.title === document.querySelector(".help-files button")?.textContent.trim()');

    await motion('reduce');
    await click('.nav a[href="#/second/schedule"]');
    await until('document.querySelectorAll(".editor-toggle").length > 1');
    assert.equal(await run('getComputedStyle(document.querySelector(".schedule-page .page-layout")).animationName'), 'none');
    assert.equal(await run('document.querySelector(".schedule-page .page-layout").offsetWidth'), advancedWidth);
    await setViewport(1920);
    await until('document.querySelector("#schedule-daily th.function-name")?.textContent === "函数名" && document.querySelector(".schedule-page [role=tablist]")?.getAttribute("aria-orientation") === "vertical"');
    assert.equal(await run('document.querySelector(".schedule-page .page-layout").offsetWidth'), 1440);
    assert.equal(await run('document.querySelector(".schedule-page .section-auxiliary")'), null);
    assert.ok(await run('document.querySelector("#schedule-daily .table").offsetWidth') >= 1170);
    assert.ok(await run('Array.from(document.querySelectorAll("#schedule-daily td.function-name")).some(cell => cell.textContent === "restart")'));
    const dailyTableFits = `(() => {
      const table = document.querySelector('#schedule-daily .table-wrap');
      return table.scrollWidth <= table.clientWidth;
    })()`;
    await setViewport(1280);
    assert.equal(await run(dailyTableFits), true, 'the table fits beside the vertical tabs');
    await setViewport(1180);
    await until('!document.querySelector("#schedule-daily th.function-name") && document.querySelector(".schedule-page [role=tablist]")?.getAttribute("aria-orientation") === "horizontal"');
    assert.deepEqual(await run('Array.from(document.querySelectorAll("#schedule-daily th"), cell => cell.textContent.trim())'),
      ['启用', '事件名', '下次执行', '优先级', '间隔（秒）', '']);
    assert.equal(await run(dailyTableFits), true, 'the desktop schedule table should show all actions');
    const checkActiveTab = async id => {
      await until(`document.activeElement?.id === "${id}-tab" && document.getElementById("${id}")?.offsetWidth > 0`);
      assert.deepEqual(await run(`Array.from(document.querySelectorAll('[role=tab][tabindex="0"]'), tab => [
        tab.id, tab.getAttribute('aria-selected'),
        document.getElementById(tab.getAttribute('aria-controls'))?.getAttribute('aria-labelledby'),
      ])`), [[id + '-tab', 'true', id + '-tab']]);
    };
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
    assert.equal(await run('document.querySelector(".editor-cell").colSpan'), 6);
    assert.equal(await run('document.querySelector(".editor-motion").getAnimations().length'), 0);
    assert.equal(await run(`Array.from(document.querySelectorAll('.schedule-page tbody [role=switch]')).every(toggle =>
      toggle.getAttribute('aria-label').includes(toggle.closest('tr').cells[1].textContent.trim()))`), true);
    await click('.editor > div:nth-child(2) > button');
    const range = '.editor .range-row:last-of-type';
    await until(`document.querySelectorAll('${range} input').length === 6`);
    assert.deepEqual(await run(`Array.from(document.querySelectorAll('${range} input'), input =>
      input.getAttribute('aria-label').split(' · ').slice(-2).join(' '))`),
      ['开始时间 时', '开始时间 分', '开始时间 秒', '结束时间 时', '结束时间 分', '结束时间 秒']);
    for (const width of [360, 520, 900]) {
      await setViewport(width);
      assert.equal(await run(dailyTableFits), true, `editing time ranges fits at ${width}px`);
      if (width <= 520) {
        assert.equal(await run(`Array.from(document.querySelectorAll('#schedule-daily .editor-toggle')).every(button => {
          const toggle = button.closest('tr').querySelector('[role=switch]');
          return Math.abs(toggle.getBoundingClientRect().right - button.getBoundingClientRect().right) <= 1;
        })`), true, `compact schedule switches align at ${width}px`);
      }
      assert.equal(await run(`(() => {
        const table = document.querySelector('#schedule-daily .table-wrap').getBoundingClientRect();
        const controls = document.querySelectorAll('#schedule-daily .editor input[type=number], #schedule-daily .editor-toggle, #schedule-daily .date-time-trigger');
        return [...controls].every(item => {
          const rect = item.getBoundingClientRect();
          return rect.left >= table.left && rect.right <= table.right;
        });
      })()`), true, `schedule actions stay in view at ${width}px`);
    }
    await setViewport(1180);
    await run(`document.querySelector('${range} input').focus()`);
    await key('Tab', 9);
    await until(`document.activeElement === document.querySelectorAll('${range} input')[1] && getComputedStyle(document.activeElement).outlineStyle === 'solid'`);
    await click('.editor-toggle');
    await until('!document.querySelector(".editor-motion")');
    await motion('no-preference');

    assert.deepEqual(await run('Array.from(document.querySelectorAll(".schedule-page [role=tab]"), tab => tab.textContent.trim())'), ['每日任务', '主线和活动']);
    await run('document.querySelector("#schedule-daily-tab").focus()');
    await checkActiveTab('schedule-daily');
    await key('ArrowRight', 39);
    await checkActiveTab('schedule-story');
    const storyHeads = 'Array.from(document.querySelectorAll("#schedule-story .acc .head"), button => [button.querySelector(".name").textContent.trim(), button.getAttribute("aria-expanded")])';
    const storyCard = '#schedule-panel-proceedPlot';
    await until('document.querySelectorAll("#schedule-story .acc").length === 2');
    assert.equal(await run('document.querySelector("#schedule-daily").offsetWidth'), 0);
    const defaultStoryHeads = [['活动一键执行', 'true'], ['剧情推进', 'false']];
    assert.deepEqual(await run(storyHeads), defaultStoryHeads);
    assert.deepEqual(await run('Array.from(document.querySelectorAll("#schedule-story .actions button"), button => button.textContent.trim())'),
      ['推活动剧情', '推活动任务', '推活动挑战']);
    const storyCardsStack = `(() => {
      const [first, second] = Array.from(document.querySelectorAll('#schedule-story .acc'),
        card => card.getBoundingClientRect());
      return first.left === second.left && first.width === second.width && first.bottom < second.top;
    })()`;
    assert.equal(await run(storyCardsStack), true);
    await checkCardScroll(storyCard, 390, 480);
    await checkFormLayout(1440, true);
    assert.equal(await run(storyCardsStack), true);
    assert.deepEqual(await run(storyHeads), defaultStoryHeads);
    assert.deepEqual(await run('Array.from(document.querySelectorAll(".section-directory button"), button => button.textContent.trim())'),
      ['活动一键执行', '剧情推进']);
    await until('document.querySelector(".section-directory [aria-current=location]")?.textContent.trim() === "活动一键执行"');
    await clickDirectory('剧情推进');
    await until('document.activeElement?.id === "schedule-panel-proceedPlot" && document.querySelector(".section-directory [aria-current=location]")?.textContent.trim() === "剧情推进"');
    assert.deepEqual(await run(storyHeads), [['活动一键执行', 'true'], ['剧情推进', 'true']]);
    await setViewport(800);
    await until('!document.querySelector(".section-directory")');
    assert.equal(await run(storyCardsStack), true);
    assert.deepEqual(await run(storyHeads), [['活动一键执行', 'true'], ['剧情推进', 'true']]);
    await run('document.querySelector("#schedule-story-tab").focus()');
    await key('ArrowLeft', 37);
    await checkActiveTab('schedule-daily');
    assert.equal(await run('document.querySelector(".schedule-page .section-header button[type=submit]")'), null);

    await click('.nav a[href="#/second/settings"]');
    await until('document.querySelector("#profile-settings")?.offsetWidth > 0');
    await checkFormLayout(1280, true);
    assert.equal(await run('document.querySelector("#task-settings").offsetWidth'), 0);
    assert.deepEqual(await run('Array.from(document.querySelectorAll("#profile-settings .acc .head"), button => button.getAttribute("aria-expanded"))'),
      ['true', 'false', 'false']);
    await checkCardScroll('#profile-settings .acc:last-child', 390, 480);
    await checkFormLayout(1280, true);
    await run('document.querySelector("#profile-settings-tab").focus()');
    await key('ArrowDown', 40);
    await checkActiveTab('push-settings');
    await key('End', 35);
    await checkActiveTab('global-settings');
    await key('ArrowDown', 40);
    await checkActiveTab('profile-settings');
    await key('ArrowUp', 38);
    await checkActiveTab('global-settings');
    await key('Home', 36);
    await checkActiveTab('profile-settings');
    await click('[aria-controls=task-settings]');
    await until('document.querySelector("#task-settings")?.offsetWidth > 0');
    assert.equal(await run('document.querySelector("#profile-settings").offsetWidth'), 0);
    const taskPanels = await run(`Array.from(document.querySelectorAll('#task-settings .acc'), panel => ({
      heading: panel.querySelector('.head .name')?.textContent.trim(),
      fieldsVisible: !!panel.querySelector('.body .form-field')?.offsetWidth,
      expanded: panel.querySelector('.head').getAttribute('aria-expanded'),
    }))`);
    assert.deepEqual(taskPanels, [
      { heading: '编队选择', fieldsVisible: true, expanded: 'true' },
      { heading: '推图设置', fieldsVisible: false, expanded: 'false' },
      { heading: '其他设置', fieldsVisible: false, expanded: 'false' },
    ]);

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
    await until('document.querySelector(".config-page .page-layout").getAnimations().length === 0');
    for (const width of [1180, 1280, 1440, 1920]) await checkFormLayout(width, true);
    await setViewport(1920, 480);
    const coffeeCard = '#config-panel-cafeInvite';
    await click(coffeeCard + ' .head');
    await until(`!document.querySelector('${coffeeCard} .body')`);
    await clickDirectory('1号咖啡厅');
    await until(`document.activeElement?.id === 'config-panel-cafeInvite-1'`);
    await until(`(() => {
      const page = document.querySelector('.config-page');
      const header = page.querySelector('.section-header').getBoundingClientRect();
      const target = document.activeElement.getBoundingClientRect();
      return target.top >= header.bottom && target.bottom < innerHeight
        && (target.top <= header.bottom + 16 || page.scrollHeight - page.clientHeight - page.scrollTop < 2);
    })()`);
    await until('document.querySelector(".section-directory [aria-current=location]")?.textContent.trim() === "1号咖啡厅"');
    assert.equal(await run('document.querySelector(".section-directory").getBoundingClientRect().top'),
      await run('document.querySelector(".config-page .section-header").getBoundingClientRect().bottom'));
    await run('document.querySelector("#config-daily-tab").focus()');
    await key('ArrowDown', 40);
    await until('document.activeElement?.id === "config-shops-tab" && document.querySelector(".section-directory button").textContent.trim() === "商店购买"');
    await checkCardScroll('#config-panel-arenaShopPriority', 1166, 723);
    await checkCardScroll('#config-panel-arenaShopPriority', 709, 920);
    await checkCardScroll('#config-panel-arenaShopPriority', 390, 620, 'reduce');
    await motion('no-preference');
    await run('document.querySelector("#config-shops-tab").focus()');
    await checkFormLayout(1180, true);
    await key('ArrowLeft', 37);
    await until('document.activeElement?.id === "config-daily-tab"');
    await checkFormLayout(1280, true);
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    assert.equal(await run(`(() => {
      const field = document.querySelector('#config-daily .short-number-field');
      const input = field.querySelector('input').getBoundingClientRect();
      const cafe = document.querySelector('#config-panel-cafeInvite');
      const rightEdges = ['.switch-field button', 'select.input', 'input[placeholder="学生名，逗号分隔"]']
        .map(selector => cafe.querySelector(selector).getBoundingClientRect().right);
      return field.closest('.group').querySelector('h3').textContent === '通用设置'
        && input.width >= 96 && input.width <= 120
        && rightEdges.every(right => Math.abs(right - input.right) <= 1)
        && input.left > field.querySelector('label').getBoundingClientRect().right;
    })()`), true, 'short numbers align with the trailing switches');
    const collapsedPanel = '#config-daily .acc:nth-child(2)';
    assert.equal(await run(`document.querySelector('${collapsedPanel} .head').getAttribute('aria-expanded')`), 'false');
    await click(collapsedPanel + ' .head');
    await until(`document.querySelector('${collapsedPanel} .body')?.getAnimations().length > 0`);
    await until(`document.querySelector('${collapsedPanel} .body')?.getAnimations().length === 0`);
    assert.equal(await run(`(() => {
      const inputs = [...document.querySelectorAll('#config-daily input[list]')];
      return inputs.length > 1 && new Set(inputs.map(input => input.list)).size === inputs.length
        && inputs.every(input => input.list && input.closest('.form-field').contains(input.list));
    })()`), true, 'student fields have independent suggestion lists');
    for (const width of [1920, 520, 360]) {
      await setViewport(width);
      await until(`document.querySelector('#config-daily-tab').parentElement.getAttribute('aria-orientation') === '${width >= 1280 ? 'vertical' : 'horizontal'}'`);
      const lessonLayout = await run(`(() => {
        const rows = [...document.querySelectorAll('${collapsedPanel} .row:has(.times)')];
        return rows.map(row => {
          const region = row.querySelector('.region').textContent.trim();
          const controls = [...row.querySelectorAll('input')];
          const names = controls.map(input => input.getAttribute('aria-label'));
          const edge = row.closest('.form-field-control').getBoundingClientRect().right;
          return { region, count: controls.length, named: new Set(names).size === 5 && names.every(name => name.includes(region)),
            offset: row.querySelector('.times').getBoundingClientRect().right - edge,
            overflow: row.scrollWidth - row.clientWidth,
            clipped: row.querySelector('.region').scrollWidth - row.querySelector('.region').clientWidth };
        });
      })()`);
      assert.ok(lessonLayout.length > 0);
      for (const row of lessonLayout) {
        assert.ok(row.named && row.count === 5 && Math.abs(row.offset) <= 1 && row.overflow <= 1 && row.clipped <= 1,
          `lesson at ${width}px: ${JSON.stringify(row)}`);
      }
    }
    await setViewport(390, 280);
    await run(`document.querySelector('${collapsedPanel} .times').focus()`);
    await key('Tab', 9);
    await until(`(() => {
      const input = document.activeElement;
      const rect = input.getBoundingClientRect();
      return input.matches('${collapsedPanel} input[type=checkbox]') &&
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === input;
    })()`);
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await click(collapsedPanel + ' .head');
    await until(`!document.querySelector('${collapsedPanel} .body')`);
    for (const [id, expected] of [
      ['config-daily', ['咖啡厅', '日程', '自动制造', '自动清好友白名单']],
      ['config-shops', ['商店购买', '竞技场商店购买']],
      ['config-sweep', ['主线清除体力', '扫荡及购买券设置']],
      ['config-battle', ['竞技场', '制约解除决战', '总力战', '战术综合测试']],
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
    for (const width of [360, 780, 1280]) {
      window.setSize(width, 800);
      await sleep(50);
      assert.equal(await run(`(() => {
        const sidebar = document.querySelector('.sidebar');
        const help = sidebar.querySelector('.global-nav a').getBoundingClientRect();
        const globe = sidebar.querySelector('.language-control').getBoundingClientRect();
        const brand = sidebar.querySelector('.brand');
        const status = brand.querySelector('.side-status').getBoundingClientRect();
        const profile = sidebar.querySelector('.cfg-block').getBoundingClientRect();
        const brandText = brand.querySelector(${width} <= 620 ? '.logo' : '.brand-copy').getBoundingClientRect();
        const bounds = sidebar.getBoundingClientRect();
        return status.width > 0 && status.height > 0 && status.left >= brandText.right
          && (${width} <= 620 ? status.right <= profile.left : status.bottom <= profile.top)
          && help.right <= globe.left && help.top === globe.top
          && globe.right <= bounds.right && bounds.bottom - globe.bottom >= 12
          && sidebar.scrollWidth <= sidebar.clientWidth;
      })()`), true, `sidebar status and footer must fit at ${width}px`);

      const language = 'document.querySelector(".language-menu:popover-open")';
      await click('.language-control');
      await until(`${language} && getComputedStyle(${language}).opacity === '1'`);
      assert.equal(await run(`(() => {
        const button = document.querySelector('.language-control').getBoundingClientRect();
        const rect = ${language}.getBoundingClientRect();
        return rect.width >= 120 && rect.left >= 0 && rect.right <= innerWidth
          && rect.top >= 0 && rect.bottom <= innerHeight && (${width} <= 620 ? rect.top >= button.bottom : rect.bottom <= button.top);
      })()`), true, `language choices must fit next to the globe at ${width}px`);
      await key('Escape', 27);
      await until('!' + language);
    }

    assert.equal(await run(`(() => {
      const styles = ['.language-menu', '.cfg-btns'].map(selector => {
        const popup = document.querySelector(selector);
        const surface = getComputedStyle(popup);
        return [surface.backgroundColor, surface.borderRadius, surface.transition,
          getComputedStyle(popup.querySelector('button')).minBlockSize];
      });
      return styles[0].every((value, index) => value === styles[1][index]) && styles[0][2].includes('opacity');
    })()`), true, 'language and profile actions share the same popup appearance and motion');
    await run('document.querySelector(".language-control").focus()');
    await key('Enter', 13);
    await until('document.activeElement?.matches(".language-menu [aria-checked=true]")');
    await key('ArrowDown', 40);
    await until('document.activeElement?.textContent.trim() === "English"');
    await key('Enter', 13);
    await until('localStorage.getItem("baas.lang") === "en_US" && document.activeElement?.getAttribute("aria-label") === "UI language"');
    await key('Enter', 13);
    await until('document.activeElement?.matches(".language-menu [aria-checked=true]")');
    await key('ArrowUp', 38);
    await key('Enter', 13);
    await until('localStorage.getItem("baas.lang") === "zh_CN"');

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

    await click('.nav a[href="#/account/schedule"]');
    await until('document.querySelector("#schedule-daily")?.offsetWidth > 0');
    await click('#schedule-story-tab');
    await until(`!!document.querySelector('${storyCard} .head:enabled')`);
    await click(storyCard + ' .head');
    const chapterInput = storyCard + ' input[type=text]';
    const startStory = storyCard + ' .actions button';
    await until(`!!document.querySelector('${chapterInput}:enabled')`);
    assert.equal(await run('document.querySelector(".schedule-page .section-header button[type=submit]")'), null);
    const chapterConfig = 'account/config.json';
    const chapterPath = path.join(scratch, 'config', chapterConfig);
    window.webContents.debugger.attach('1.3');
    const waitForWrite = await watchConfigWrites(window.webContents.debugger);
    await run(`(() => {
      const input = document.querySelector('${chapterInput}');
      input.focus();
      input.value = '1';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitForWrite('set', params => params.key === 'main_story_regions' && params.value === '1');
    assert.equal(JSON.parse(await fs.readFile(chapterPath, 'utf8')).main_story_regions, '1');

    const taskRequest = path.join(scratch, 'task-request.json');
    await run(`(() => {
      const input = document.querySelector('${chapterInput}');
      input.value = 'reject';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('${startStory}').click();
    })()`);
    await until('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("模拟章节保存失败"))');
    await until(`document.querySelector('${startStory}')?.matches(':enabled')`);
    const failedField = `document.querySelector('${chapterInput}').closest('.form-field')`;
    await until(`${failedField}.textContent.includes('保存失败') && ${failedField}.querySelector('button')?.textContent.trim() === '重试'`);
    const retryRequest = new Promise(resolve => {
      function sent(_event, method, { response }) {
        if (method !== 'Network.webSocketFrameSent' || response.opcode !== 1) return;
        const frame = JSON.parse(response.payloadData);
        if (frame.f !== 'set' || frame.v.key !== 'main_story_regions' || frame.v.value !== 'reject') return;
        window.webContents.debugger.off('message', sent);
        resolve(true);
      }
      window.webContents.debugger.on('message', sent);
    });
    await run(`${failedField}.querySelector('button').click()`);
    assert.equal(await Promise.race([retryRequest, sleep(3000).then(() => false)]), true, 'retry sends the failed draft');
    await until(`${failedField}.textContent.includes('保存失败')`);
    await assert.rejects(fs.access(taskRequest), { code: 'ENOENT' });
    assert.equal(JSON.parse(await fs.readFile(chapterPath, 'utf8')).main_story_regions, '1');

    // Launch immediately, before the debounce timer can write the latest edit.
    await run(`(() => {
      const input = document.querySelector('${chapterInput}');
      input.value = '1,2';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('${startStory}').click();
    })()`);
    await until('Array.from(document.querySelectorAll(".toast")).some(item => item.textContent.includes("已提交任务"))');
    assert.deepEqual(JSON.parse(await fs.readFile(taskRequest, 'utf8')),
      { config: 'account', task: 'main_story', chapters: '1,2' });
    assert.equal(await run(`${failedField}.textContent.includes('保存失败')`), false);

    await click('.nav a[href="#/account/settings"]');
    await until('document.querySelector(".settings-page .page-layout")?.getAnimations().length === 0 && document.querySelector("#adbIP:enabled")');
    for (const width of [1180, 1280, 1440, 1920]) await checkFormLayout(width, true);
    const deviceFieldPosition = `(() => {
      const address = document.querySelector('#adbIP').getBoundingClientRect();
      const port = document.querySelector('#adbPort').getBoundingClientRect();
      return { sameRow: address.top === port.top, widthRatio: address.width / port.width };
    })()`;
    const deviceFields = await run(deviceFieldPosition);
    assert.equal(deviceFields.sameRow, true);
    assert.ok(deviceFields.widthRatio >= 2.9 && deviceFields.widthRatio <= 3.1, JSON.stringify(deviceFields));
    assert.equal(await run('document.querySelector(".settings-page .section-header button[type=submit]")'), null);
    await click('#push-settings-tab');
    await checkFormLayout(1920, true);
    const directoryLabels = () => run('Array.from(document.querySelectorAll(".section-directory button"), button => button.textContent.trim())');
    assert.deepEqual(await directoryLabels(), ['推送通知', '通知触发条件', '推送渠道']);
    await click('#settings-push .head');
    await until('!document.querySelector("#settings-push .body")');
    await clickDirectory('推送渠道');
    await until('document.activeElement?.id === "settings-push-channels" && document.querySelector(".section-directory [aria-current=location]")?.textContent.trim() === "推送渠道"');
    await click('#task-settings-tab');
    assert.deepEqual(await directoryLabels(), ['编队选择', '推图设置', '其他设置']);
    await clickDirectory('推图设置');
    await until('document.activeElement?.id === "settings-panel-exploreConfig" && !!document.querySelector("#settings-panel-exploreConfig .body")');
    await click('#global-settings-tab');
    assert.deepEqual(await directoryLabels(), ['网页访问', '当前访问地址', '监听地址']);
    await clickDirectory('监听地址');
    await until('document.activeElement?.id === "settings-web-listener" && document.querySelector(".section-directory [aria-current=location]")?.textContent.trim() === "监听地址"');
    await checkFormLayout(1280, true);
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await click('.nav a[href="#/account/schedule"]');
    await until('document.querySelector("#schedule-story")?.offsetWidth > 0');
    await until(`document.querySelector('${chapterInput}')?.value === '1,2' && document.querySelector('${startStory}:enabled') && !document.querySelector('#schedule-story .actions button:disabled')`);
    const enabledActions = await run('Array.from(document.querySelectorAll("#schedule-story .actions button:enabled"), button => button.textContent.trim())');
    for (const label of ['推活动剧情', '推活动任务', '推活动挑战', '开始推主线剧情', '开始推小组剧情', '开始推支线剧情', '开始推活动回顾剧情']) {
      assert.ok(enabledActions.includes(label), `返回调度页后未启用${label}`);
    }
    const after = await profileFiles();
    assert.deepEqual(JSON.parse(after[chapterConfig]), {
      ...JSON.parse(before[chapterConfig]),
      main_story_regions: '1,2',
    });
    assert.deepEqual({ ...after, [chapterConfig]: before[chapterConfig] }, before);

    await click('#schedule-daily-tab');
    const restartRow = 'tr:has(.date-time-trigger[aria-label*="凌晨四点重启"])';
    const dateTrigger = `${restartRow} .date-time-trigger`;
    const datePanel = '.date-time-panel:popover-open';
    const dateLabel = `document.querySelector('${dateTrigger}').getAttribute('aria-label')`;
    const previousDateLabel = await run(dateLabel);
    await run(`document.querySelector('${dateTrigger}').focus()`);
    await key('Enter', 13);
    await until(`document.activeElement?.matches('${datePanel} .calendar-day')`);
    const previousDay = await run('document.activeElement.dataset.day');
    await key('ArrowRight', 39);
    await until(`document.activeElement?.dataset.day !== '${previousDay}'`);
    await key('Enter', 13);
    await openPicker(`${datePanel} .picker-hour`);
    await key('ArrowDown', 40);
    await key('Enter', 13);
    await until(`!!document.querySelector('${datePanel} .picker-hour:not(:open)')`);
    const nextTick = await run(`(() => {
      const panel = document.querySelector('${datePanel}');
      const day = panel.querySelector('.calendar-day.selected').dataset.day;
      const hour = panel.querySelector('.picker-hour').value;
      const minute = panel.querySelector('.picker-minute').value;
      return new Date(day + 'T' + hour + ':' + minute).getTime() / 1000;
    })()`);
    await click(`${datePanel} button[type=submit]`);
    await until(`${dateLabel} !== ${JSON.stringify(previousDateLabel)} && !document.querySelector('${datePanel}')`);
    const eventPath = path.join(scratch, 'config', 'account', 'event.json');
    const savedEvents = JSON.parse(await fs.readFile(eventPath, 'utf8'));
    assert.equal(savedEvents.find(event => event.func_name === 'restart').next_tick, nextTick);

    window.setSize(360, 640);
    await run(`document.querySelector('${dateTrigger}').scrollIntoView({ block: 'center', inline: 'center' })`);
    await click(dateTrigger);
    await until(`document.querySelector('${datePanel}')?.getBoundingClientRect().width > 0`);
    const calendarFrame = `(() => {
      const rect = document.querySelector('${datePanel}').getBoundingClientRect();
      const style = getComputedStyle(document.querySelector('${datePanel}'));
      return { width: innerWidth, height: innerHeight, rect: rect.toJSON(), area: style.positionArea,
        fits: rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth };
    })()`;
    const firstFrame = await run(calendarFrame);
    const frames = [firstFrame];
    for (let i = 0; i < 6; i++) {
      frames.push(await run(`new Promise(resolve => requestAnimationFrame(() => resolve(${calendarFrame})))`));
    }
    console.log('CALENDAR_FRAMES', JSON.stringify(frames));
    assert.equal(firstFrame.fits, true, 'the calendar stays within a narrow viewport');
    assert.ok(frames.every(frame => frame.fits), 'the calendar remains inside after opening');
    await key('Escape', 27);
    await until(`!document.querySelector('${datePanel}') && document.activeElement?.matches('.date-time-trigger')`);
    await click('.nav a[href="#/account/settings"]');
    await until('document.querySelector("#global-settings")?.offsetWidth > 0');
    await click('#profile-settings-tab');
    await until('!!document.querySelector("#adbPort")');
    assert.equal((await run(deviceFieldPosition)).sameRow, false, 'the device fields stack in narrow cards');
    await setViewport(1440);
    await until('!!document.querySelector(".device-results.in-sidebar")');
    const results = '.device-results.in-sidebar';
    await until(`document.querySelector('${results} [role=status]').textContent.trim() === '尚未刷新设备列表'`);
    assert.ok(await run('document.querySelector(".device-results.in-sidebar.card")?.offsetWidth > 0'));
    await click(results + ' .device-refresh');
    await until(`document.querySelectorAll('${results} li').length === 3`);
    await run(`(() => {
      for (const [id, value] of [['adbIP', '192.0.2.20'], ['adbPort', '5556']]) {
        const field = document.getElementById(id);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('.adb-tools button[type=submit]').click();
    })()`);
    await until(`document.querySelector('${results} [role=status]').textContent.trim() === '当前设备在线'
      && Array.from(document.querySelectorAll('.toast')).some(item => item.textContent.includes('设备已连接：192.0.2.20:5556'))`);
    await click(results + ' li:nth-child(2) button');
    await until(`document.querySelector('#adbIP').value === '2001:db8::5'
      && document.querySelector('#adbPort').value === '5555'
      && document.querySelector('${results} [aria-current=true]').textContent.trim() === '[2001:db8::5]:5555'`);
    await setViewport(360, 640);
    await until('document.querySelectorAll(".device-results li").length === 3');
    // Enable the legacy browser update form in this service's isolated working directory.
    await fs.writeFile(path.join(scratch, 'setup.toml'), '[General]\nget_remote_sha_method = "github"\n');
    await click('.global-nav a[href="#/update"]');
    await until('!!document.querySelector(".doc-frame")');
    assert.equal(await run(`(() => {
      const page = document.querySelector('.update-page');
      const files = document.querySelector('.help-files').getBoundingClientRect();
      const reader = document.querySelector('.help-reader').getBoundingClientRect();
      return files.bottom <= reader.top && page.scrollWidth <= page.clientWidth;
    })()`), true, 'the reader stacks without horizontal overflow in a narrow window');
    await until('document.querySelector("#upd-sha")?.value === "github"');
    for (const width of [1280, 960, 520, 360]) {
      await setViewport(width);
      assert.equal(await run(`(() => {
        const page = document.querySelector('.update-page');
        const titles = Array.from(document.querySelectorAll('.settings-card h2'));
        const fields = Array.from(document.querySelectorAll('.settings-card .form-field'));
        const about = page.querySelector('.version-bar');
        return about.getBoundingClientRect().bottom < page.querySelector('.web-update').getBoundingClientRect().top
          && about.scrollWidth <= about.clientWidth && page.scrollWidth <= page.clientWidth
          && titles.length === 2 && fields.length === 2
          && !document.querySelector('#upd-cdk')
          && !Array.from(document.querySelectorAll('#upd-sha option')).some(option => /mirror/i.test(option.value))
          && titles.every(title => getComputedStyle(title).color === getComputedStyle(title.closest('.settings-card')).color && getComputedStyle(title).fontSize === '15px')
          && fields.every(field => {
            const label = field.querySelector('label').getBoundingClientRect();
            const control = field.querySelector('.input').getBoundingClientRect();
            return label.bottom <= control.top && label.left === control.left
              && Math.abs(control.right - field.getBoundingClientRect().right) <= 1;
          });
      })()`), true, `browser update form layout at ${width}px`);
    }
    const upstream = (await fs.readFile(path.join(root, 'pyproject.toml'), 'utf8'))
      .match(/commit = "([0-9a-f]{40})"/)[1];
    await until('!!document.querySelector(".upstream a")');
    assert.deepEqual(await run(`(() => {
      const a = document.querySelector('.upstream a');
      return [a.textContent.trim().split(' · ').pop(), a.href, a.getClientRects().length];
    })()`), [upstream.slice(0, 8), 'https://github.com/pur1fying/blue_archive_auto_script/commit/' + upstream, 1]);

    await open('#/account/settings');
    await until('!!document.querySelector("#adbIP:enabled")?.value');
    const peer = new BrowserWindow({ show: false, webPreferences: {backgroundThrottling: false} });
    const input = value => `(() => {
      const el = document.querySelector('#adbIP');
      el.focus();
      el.value = '${value}';
      el.dispatchEvent(new Event('input', {bubbles: true}));
    })()`;
    try {
      await peer.loadURL(url + '/#/account/settings');
      await peer.webContents.executeJavaScript(`new Promise(resolve => {
        const timer = setInterval(() => {
          if (document.querySelector('#adbIP:enabled')?.value) {clearInterval(timer); resolve(true);}
        }, 30);
      })`);
      const read = async dir => JSON.parse(await fs.readFile(path.join(scratch, 'config', dir, 'config.json'), 'utf8'));
      window.webContents.debugger.attach('1.3');
      peer.webContents.debugger.attach('1.3');
      const peerWrite = await watchConfigWrites(peer.webContents.debugger);
      const localWrite = await watchConfigWrites(window.webContents.debugger);
      const nameBefore = (await read('account')).name;
      const secondBefore = (await read('second')).name;
      async function rename(value) {
        await click('.cfg-toggle');
        await click('.cfg-btns button:nth-child(2)');
        await until('document.activeElement?.matches("dialog[open] input")');
        if (value) await run(`(() => {
          const field = document.querySelector('dialog[open] input');
          field.value = ${JSON.stringify(value)};
          field.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
      }
      async function cancelRename(keyboard) {
        if (keyboard) await key('Escape', 27);
        else await click('dialog[open] button[type=button]');
        await until('!document.querySelector("dialog[open]")');
      }
      async function changeAddress(address) {
        await peer.webContents.executeJavaScript(input(address));
        const reply = await peerWrite('set', params => params.key === 'adbIP' && params.value === address);
        assert.equal((await read('account')).adbIP, address);
        assert.equal(reply.result.type, 'ack');
        return reply;
      }
      async function expectAddress(address) {
        await until(`document.querySelector('#adbIP')?.value === '${address}'
          && !document.querySelector('aside[role=alert]')`);
        assert.equal((await read('account')).name, nameBefore);
      }
      await rename();
      await cancelRename(false);
      await changeAddress('192.0.2.47');
      await expectAddress('192.0.2.47');

      await rename('discard');
      await changeAddress('192.0.2.48');
      await cancelRename(true);
      await expectAddress('192.0.2.48');

      await rename('discard again');
      await cancelRename(false);
      await changeAddress('192.0.2.49');
      await expectAddress('192.0.2.49');

      await rename('stale');
      await changeAddress('192.0.2.50');
      await click('dialog[open] button[type=submit]');
      await until('!document.querySelector("dialog[open]") && !!document.querySelector("aside[role=alert] .primary")');
      assert.equal((await read('account')).name, nameBefore);
      await click('aside[role=alert] button:not(.primary)');
      await expectAddress('192.0.2.50');

      await rename('updated');
      await click('dialog[open] button[type=submit]');
      await localWrite('set', params => params.key === 'name' && params.value === 'updated');
      await until('!document.querySelector("dialog[open]") && !document.querySelector("aside[role=alert]")');
      assert.equal((await read('account')).name, 'updated');

      await rename('wrong profile');
      await run("location.hash = '#/second/settings'");
      await until('document.querySelector(".cfg-block select").value === "second" && !document.querySelector("dialog[open]")');
      assert.equal((await read('second')).name, secondBefore);
      await selectProfile('account');
      await until('document.querySelector("#adbIP")?.value === "192.0.2.50"');
      await run(input('192.0.2.51'));
      await rename('cancel with draft');
      await cancelRename(true);
      await localWrite('set', params => params.key === 'adbIP' && params.value === '192.0.2.51');
      assert.equal((await read('account')).adbIP, '192.0.2.51');
      assert.equal((await read('account')).name, 'updated');
      console.log('RENAME_LIFECYCLE_OK');
      await peer.webContents.executeJavaScript(input('192.0.2.31'));
      await sleep(160);
      await run(input('192.0.2.32'));
      await until('!!document.querySelector("aside[role=alert] .primary")');
      await sleep(600);
      await rename('cancel during conflict');
      await cancelRename(false);
      assert.equal((await read('account')).name, 'updated');
      await click('aside[role=alert] summary');
      assert.match(await run('document.querySelector("aside[role=alert]").innerText'), /192\.0\.2\.31/);
      assert.equal(await run('document.querySelector("#adbIP").value'), '192.0.2.32');
      assert.equal((await read('account')).adbIP, '192.0.2.31');
      await click('aside[role=alert] .primary');
      await until('!document.querySelector("aside[role=alert]")');
      await sleep(300);
      assert.equal((await read('account')).adbIP, '192.0.2.32');

      const file = path.join(scratch, 'config/account/config.json');
      const external = await read('account');
      external.adbIP = '192.0.2.34';
      await fs.writeFile(file, JSON.stringify(external));
      await run(input('192.0.2.35'));
      await until('!!document.querySelector("aside[role=alert] .primary")');
      assert.equal((await read('account')).adbIP, '192.0.2.34');
      await click('aside[role=alert] button:not(.primary)');
      await until('document.querySelector("#adbIP")?.value === "192.0.2.34"');
      const other = (await read('second')).adbIP;
      await run(input('192.0.2.33'));
      await run("document.querySelector('#adbIP').blur(); location.hash = '#/second/settings'");
      await until('!!document.querySelector("#adbIP:enabled") && location.hash === "#/second/settings"');
      await sleep(900);
      assert.equal(await run('document.querySelector("#adbIP").value'), other);
      assert.equal((await read('account')).adbIP, '192.0.2.33');
      assert.equal((await read('second')).adbIP, other);

      async function advancedName(name) {
        await run("location.hash = '#/account/advanced'");
        await until('!!document.querySelector(".adv-row")');
        await run(`(() => {
          const row = [...document.querySelectorAll('.adv-row')].find(r =>
            r.querySelector('.k').firstChild.textContent.trim() === 'name');
          const el = row.querySelector('input');
          el.focus();
          el.value = ${JSON.stringify(name)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.blur();
        })()`);
        const reply = await localWrite('set', p => p.key === 'name' && p.value === name);
        assert.equal(reply.result.type, 'ack');
        assert.equal((await read('account')).name, name);
        return reply;
      }

      async function syncedAfterRename(name, address, revision) {
        await run("location.hash = '#/account/settings'");
        await until('!!document.querySelector("#adbIP:enabled")?.value');
        const reply = await changeAddress(address);
        assert.equal(reply.params.revision, revision);
        assert.equal(reply.result.snapshot.name, name);
        assert.equal(reply.result.snapshot.adbIP, address);
        const displayed = `document.querySelector('#adbIP')?.value === '${address}'
          && document.querySelector('.cfg-block select').selectedOptions[0].textContent === '${name}（account）'
          && !document.querySelector('aside[role=alert]')`;
        await until(displayed);
        assert.equal(await peer.webContents.executeJavaScript(displayed), true);
        assert.equal((await read('account')).name, name);
        return reply.result.snapshot._revision;
      }

      await selectProfile('account');
      await until('document.querySelector("#adbIP")?.value === "192.0.2.33"');
      const advanced = await advancedName('accepted');
      const latest = await syncedAfterRename('accepted', '192.0.2.67', advanced.result.snapshot._revision);
      await rename('confirmed');
      await click('dialog[open] button[type=submit]');
      const dialog = await localWrite('set', p => p.key === 'name' && p.value === 'confirmed');
      assert.equal(dialog.params.revision, latest);
      assert.equal(dialog.result.type, 'ack');
      await until('!document.querySelector("dialog[open]")');
      const afterDialog = await syncedAfterRename('confirmed', '192.0.2.68', dialog.result.snapshot._revision);

      // An unrelated advanced draft must outlive either source of a name change.
      await run("location.hash = '#/account/advanced'");
      await until('!!document.querySelector(".adv-row textarea")');
      await run(`(() => {
        const el = document.querySelector('.adv-row textarea');
        el.value = '["pending"]';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      const withDraft = await advancedName('with draft');
      assert.equal(withDraft.params.revision, afterDialog);
      await rename('dialog with draft');
      await click('dialog[open] button[type=submit]');
      await localWrite('set', p => p.key === 'name' && p.value === 'dialog with draft');
      await until('!document.querySelector("dialog[open]")');
      await changeAddress('192.0.2.69');
      await until('!!document.querySelector("aside[role=alert]")');
      assert.equal(await run('document.querySelector(".adv-row textarea").value'), '["pending"]');
      await click('aside[role=alert] button:not(.primary)');
      await run("location.hash = '#/account/settings'");
      await until('document.querySelector("#adbIP")?.value === "192.0.2.69"');
      console.log('RENAME_SOURCES_OK');
      const { checkRenameReplies } = require('./rename-replies.cjs');
      await checkRenameReplies({ run, until, click, rename, cancelRename, read, peer, changeAddress, localWrite });

      await run("location.hash = '#/account/config'");
      await until('!!document.querySelector("[aria-controls=config-sweep]")');
      await click('[aria-controls=config-sweep]');
      const hard = '#config-sweep input[data-config-key=hardPriority]';
      await until(`!!document.querySelector('${hard}')?.value`);
      async function sweep(value) {
        await run(`(() => {
          const el = document.querySelector('${hard}');
          el.focus();
          el.value = '${value}';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.blur();
        })()`);
        return localWrite('set_sweep', p => p.key === 'hardPriority' && p.value === value);
      }
      // A refresh has already saved this list and completed two stages. Do not refill them.
      const priority = '29-3-3,29-2-3,29-1-3';
      const refreshed = { ...await read('account'), hardPriority: priority, unfinished_hard_tasks: [[29, 1, 3]] };
      await fs.writeFile(file, JSON.stringify(refreshed));
      const matched = await sweep(priority);
      assert.equal(matched.result.type, 'conflict');
      await until(`document.querySelector('${hard}').value === '${priority}' && !document.querySelector('aside[role=alert]')`);
      assert.deepEqual(await read('account'), refreshed);
      const next = await sweep('29-1-3');
      assert.equal(next.params.revision, matched.result.snapshot._revision);
      assert.equal(next.result.type, 'ack');
      assert.equal((await read('account')).hardPriority, '29-1-3');
      await fs.writeFile(file, JSON.stringify(refreshed));
      await sweep('29-2-3');
      await until('!!document.querySelector("aside[role=alert] .primary")');
      assert.deepEqual(await read('account'), refreshed);
      await click('aside[role=alert] button:not(.primary)');
      await until(`document.querySelector('${hard}').value === '${priority}'`);
    } finally {
      peer.destroy();
    }
    await setViewport(390, 620);
    await motion('reduce');
    await click('#config-shops-tab');
    const shopNumber = '#config-panel-shopPriority input[type=number]';
    await until(`!!document.querySelector('${shopNumber}:enabled')`);
    await click('#config-panel-arenaShopPriority > .head');
    await until('!!document.querySelector("#config-panel-arenaShopPriority .body")');
    await run(`(() => {
      const input = document.querySelector('${shopNumber}');
      const page = input.closest('.page-viewport');
      page.scrollTop += input.getBoundingClientRect().top - page.getBoundingClientRect().top - 12;
      input.focus({preventScroll: true});
    })()`);
    await until(`document.activeElement.matches('${shopNumber}') && document.activeElement.getBoundingClientRect().top >= document.querySelector('.section-navigation').getBoundingClientRect().bottom`);
    const number = await run(`(() => {
      const input = document.activeElement;
      const rect = input.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, value: input.value,
        top: input.closest('.page-viewport').scrollTop, selection: getSelection().toString() };
    })()`);
    assert.ok(number.value && number.selection === number.value, 'focus selects the current number');
    await hover(number.x, number.y);
    await until(`document.activeElement.matches('${shopNumber}:hover')`);
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: number.x, y: number.y, deltaX: 0, deltaY: 60,
    });
    await until(`document.querySelector('.config-page').scrollTop > ${number.top}`);
    assert.equal(await run('window.scrollY'), 0);
    assert.equal(await run('document.activeElement.value'), number.value);
    const shopOffset = await run('document.querySelector(".config-page").scrollTop');
    await click('#config-battle-tab');
    await until('document.querySelector(".config-page").scrollTop === 0');
    await click('#config-shops-tab');
    const restoredShop = `document.querySelector('#config-shops')?.offsetWidth > 0 && document.querySelector('#config-panel-arenaShopPriority .body') && Math.abs(document.querySelector('.config-page').scrollTop - ${shopOffset}) <= 1`;
    await until(restoredShop);
    await run('location.hash = "#/second/config"');
    await until('document.querySelector("#config-daily")?.offsetWidth > 0');
    await run('location.hash = "#/account/config"');
    await until(restoredShop);
    await click('.nav a[href="#/account/home"]');
    await until('!!document.querySelector(".log-search") && !!document.querySelector(".task-run button:enabled")');
    await run(`(() => {
      const search = document.querySelector('.log-search');
      search.value = 'no-such-entry-1234';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until('!!document.querySelector(".log-empty button")');
    await click('.log-empty button');
    assert.equal(await run('document.querySelector(".log-search").value'), '');
    let launches = 0;
    window.webContents.debugger.on('message', (_event, method, { response }) => {
      if (method === 'Network.webSocketFrameSent' && response.opcode === 1 && JSON.parse(response.payloadData).f === 'run_task') launches++;
    });
    await run(`(() => {
      const task = document.querySelector('.task-run input');
      task.value = 'main_story';
      task.dispatchEvent(new Event('input', { bubbles: true }));
      task.form.requestSubmit();
      task.form.requestSubmit();
    })()`);
    await until('!!document.querySelector(".task-run button:enabled") && [...document.querySelectorAll(".toast")].some(el => el.textContent.includes("已提交任务"))');
    assert.equal(launches, 1, 'duplicate task submissions send one request');
    await click('.nav a[href="#/account/schedule"]');
    await until('!!document.querySelector("#schedule-daily-tab")');
    await click('#schedule-daily-tab');
    const taskLabel = '#schedule-daily .task-name label';
    await until(`!!document.querySelector('${taskLabel}')?.control`);
    const taskSwitch = `document.querySelector('${taskLabel}').control`;
    const checked = await run(`${taskSwitch}.getAttribute('aria-checked')`);
    await click(taskLabel);
    await until(`!${taskSwitch}.disabled && ${taskSwitch}.getAttribute('aria-checked') !== '${checked}'`);
    await run(`${taskSwitch}.focus()`);
    await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    await until(`!${taskSwitch}.disabled && ${taskSwitch}.getAttribute('aria-checked') === '${checked}'`);
    // 隔离配置模拟两个商店的旧勾选及日程区域变化，查看不应确认或改写配置。
    const reviewFile = path.join(scratch, 'config', 'account', 'config.json');
    const baseline = await fs.readFile(reviewFile, 'utf8');
    const oldProfile = JSON.parse(baseline);
    Object.assign(oldProfile, { CommonShopList: [1], TacticalChallengeShopList: [1], lesson_region_catalog: ['旧区域'] });
    await fs.writeFile(reviewFile, JSON.stringify(oldProfile));
    await open('#/account/home');
    const badge = `document.querySelector('.nav a[href="#/account/config"].unread')`;
    await until(`!!${badge}`);
    await run('location.hash = "#/second/config"');
    await until('!!document.querySelector("#config-shops-tab")');
    assert.equal(await run(`!!document.querySelector('#config-shops-tab.unread')`), false);
    await run('location.hash = "#/account/home"');
    await until(`!!${badge}`);
    await run(`${badge}.click()`);
    await until(`!!document.querySelector('#config-shops-tab.unread') && !!document.querySelector('#config-daily-tab.unread')`);
    const unreadCard = id => `document.querySelector('#config-panel-' + ${JSON.stringify(id)} + ' .name.unread')`;
    const regular = unreadCard('shopPriority');
    const arena = unreadCard('arenaShopPriority');
    const lesson = unreadCard('schedulePriority');
    await until(`!!${regular} && !!${arena} && !!${lesson}`);
    window.webContents.debugger.attach('1.3');
    await setViewport(390, 620);
    await until(`!${badge}.querySelector('span').offsetWidth && getComputedStyle(${badge}, '::after').width === '8px'`);
    assert.equal(await run(`document.getElementById(${badge}.getAttribute('aria-describedby')).textContent`), '有新内容');
    await setViewport(1600, 900);
    await until(`!!document.querySelector('.section-directory button.unread')`);
    const original = await profileFiles();
    await click('#config-shops-tab');
    await until(`!${regular} && !!${arena} && !!document.querySelector('#config-shops-tab.unread')`);
    await until(`document.querySelector('.section-directory button.unread')?.textContent.trim() === '竞技场商店购买'`);
    await clickDirectory('竞技场商店购买');
    await until(`!${arena} && !document.querySelector('#config-shops-tab.unread') && !!${badge}`);
    await click('#config-daily-tab');
    await click('#config-panel-schedulePriority > .head');
    await until(`!${lesson} && !${badge}`);
    const pendingReviews = `document.querySelector('.nav a[href="#/account/config"].attention')`;
    await until(`!!${pendingReviews} && !!document.querySelector('#config-shops-tab.attention') && !!document.querySelector('#config-daily-tab.attention')`);
    assert.deepEqual(await profileFiles(), original, 'reading notices leaves all pending reviews intact');
    await open('#/account/config');
    await until(`!!document.querySelector('#config-shops-tab') && !!document.querySelector('#config-panel-shopPriority [role=status]')`);
    assert.equal(await run(`!!${badge}`), false, 'reopening does not revive read notices');
    await until(`!!${pendingReviews}`);
    oldProfile.CommonShopList = [0, 1];
    await fs.writeFile(reviewFile, JSON.stringify(oldProfile));
    await open('#/account/config');
    await until(`!!${regular} && !${arena} && !${lesson} && !!${badge}`);
    await fs.writeFile(reviewFile, baseline);
    await open('#/account/home');
    await until(`!!document.querySelector('.run-toggle') && !${pendingReviews} && !${badge}`);

    // Simulate a previous release's catalog in this isolated browser profile.
    await until(`['fields', 'tasks', 'activity.CN'].every(key => localStorage.getItem('yab.seen.account.' + key))`);
    const scheduleDot = `document.querySelector('.nav a[href="#/account/schedule"].unread')`;
    assert.equal(await run(`!!${scheduleDot}`), false);
    await run(`(() => {
      for (const [key, id] of [['tasks', 'restart'], ['fields', 'cafe_reward_collect_hour_reward']]) {
        const name = 'yab.seen.account.' + key;
        const ids = JSON.parse(localStorage.getItem(name));
        if (!ids.includes(id)) throw Error(id);
        localStorage.setItem(name, JSON.stringify(ids.filter(value => value !== id)));
      }
      localStorage.setItem('yab.seen.account.activity.JP', 'other-server');
    })()`);
    await open('#/account/home');
    await until(`!!${scheduleDot} && !!${badge}`);
    await click('.nav a[href="#/account/schedule"]');
    await until(`!!document.querySelector('#schedule-daily-tab.unread') && !!document.querySelector('.task-name .unread')`);
    assert.equal(await run(`!!document.querySelector('#schedule-story-tab.unread')`), false);
    await until(`!${scheduleDot} && !!${badge}`);
    await click('.nav a[href="#/account/config"]');
    await until(`!!document.querySelector('#config-panel-cafeInvite .form-field-label.unread')`);
    await until(`!${badge} && !${pendingReviews}`);
    const activity = await run(`JSON.parse(localStorage.getItem('yab.seen.account.activity.CN'))[0]`);
    const stageDir = path.join(scratch, 'src', 'explore_task_data', 'activities');
    await fs.mkdir(stageDir, { recursive: true });
    await fs.writeFile(path.join(stageDir, activity + '.json'), '{}');
    await open('#/account/schedule');
    await until(`!!${scheduleDot} && !!document.querySelector('#schedule-story-tab.unread')`);
    assert.equal(await run(`!!document.querySelector('#schedule-daily-tab.unread')`), false);
    await click('#schedule-story-tab');
    await until(`document.querySelector('#schedule-panel-eventMap')?.innerText.includes('活动支持已更新') && !${scheduleDot}`);
    assert.equal(await run(`localStorage.getItem('yab.seen.account.activity.JP')`), 'other-server');

    const helpDir = path.join(scratch, 'src', 'descriptions', 'zh_CN');
    const firstDoc = (await fs.readdir(helpDir)).filter(file => file.endsWith('.html')).sort()[0];
    await fs.appendFile(path.join(helpDir, firstDoc), '<p>新版说明</p>');
    await fs.writeFile(path.join(helpDir, '新增文档.html'), '<p>新说明</p>');
    const helpDot = `document.querySelector('.global-nav a.unread')`;
    await open('#/account/home');
    await until(`!!${helpDot}`);
    await click('.global-nav a');
    await until(`!!document.querySelector('.doc-frame') && document.querySelectorAll('.help-files .unread').length === 2`);
    await selectLanguage('English');
    await until(`!${helpDot} && !document.querySelector('.help-files .unread')`);
    await selectLanguage('简体中文');
    await until(`!!${helpDot} && !!document.querySelector('.help-files button.unread[aria-current=true]')`);
    await click('.help-files button[aria-current=true]');
    await until(`document.querySelectorAll('.help-files .unread').length === 1 && !!${helpDot}`);
    await click('.help-files button.unread');
    await until(`!${helpDot} && !document.querySelector('.help-files .unread')`);

    const pluginDot = `document.querySelector('.nav a[href="#/account/plugins"].attention')`;
    const plugin = 'baas.inventory-calculator';
    const external = 'fixture.calculator';
    const pluginDir = path.join(scratch, 'plugins', external);
    await fs.mkdir(pluginDir, { recursive: true });
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'server/plugins/bundled', plugin, 'plugin.json'), 'utf8'));
    await fs.writeFile(path.join(pluginDir, 'plugin.json'), JSON.stringify({ ...manifest, id: external }));
    const pluginFile = path.join(scratch, 'config/account/plugins.json');
    const pluginState = { schema_version: 1, plugins: { [plugin]: { enabled: true }, [external]: { enabled: true } } };
    await fs.writeFile(pluginFile, JSON.stringify(pluginState));
    await open('#/account/home');
    await until(`!!${pluginDot}`);
    await click('.nav a[href="#/account/plugins"]');
    await until(`!!document.querySelector('.tool.attention') && !!${pluginDot}`);
    pluginState.plugins[external].enabled = false;
    await fs.writeFile(pluginFile, JSON.stringify(pluginState));
    await open('#/account/plugins');
    await until(`document.querySelectorAll('.tool').length > 1 && !${pluginDot}`);
    async function calculate(empty_cells) {
      const job = await run(`fetch('/api/plugins/run', {method: 'POST',
        headers: {'X-YAB-Plugin': '1', 'Content-Type': 'application/json'},
        body: JSON.stringify({config_id:'account', plugin_id:'${plugin}', action_id:'solve',
          request_id:crypto.randomUUID(), input:{empty_cells:${JSON.stringify(empty_cells)}}})
      }).then(r => r.json())`);
      assert.ok(job.id, JSON.stringify(job));
      await open('#/account/plugins');
    }
    await calculate([1, 1]);
    await until(`!!${pluginDot} && !!document.querySelector('.history summary.attention')`);
    await open('#/second/plugins');
    await until(`!!document.querySelector('.tool') && !document.querySelector('.tool.attention')`);
    await calculate([1]);
    await until(`!${pluginDot} && document.querySelector('.history')?.innerText.includes('已完成') && !document.querySelector('.history summary.attention')`);
    assert.deepEqual(errors, []);
    console.log('CONFIG_NAVIGATION_OK');
    return 0;
  } catch (error) {
    console.error(error);
    return 1;
  } finally {
    backend?.kill();
    window?.destroy();
    console.log('NAV_CLOSED');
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
    console.log('NAV_EXIT', result.code, 'closed', result.logs.includes('NAV_CLOSED'),
      result.logs.match(/CALENDAR_FRAMES .*/)?.[0]);
    assert.equal(result.code, 0, result.logs);
    assert.match(result.logs, /CONFIG_NAVIGATION_OK/);
  });
}
