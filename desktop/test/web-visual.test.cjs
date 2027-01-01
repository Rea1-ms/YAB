'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { webTest } = require('./web-test.cjs');

function formLayout({ setViewport, until, run }) {
  return async function checkFormLayout(width, hasAuxiliary) {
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
  };
}

function layoutTest(name, check) {
  webTest(__filename, name, async page => {
    const { open, run, until, click, setViewport, motion, key, profileFiles } = page;
    const checkFormLayout = formLayout(page);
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

    const checkActiveTab = async id => {
      await until(`document.activeElement?.id === "${id}-tab" && document.getElementById("${id}")?.offsetWidth > 0`);
      assert.deepEqual(await run(`Array.from(document.querySelectorAll('[role=tab][tabindex="0"]'), tab => [
        tab.id, tab.getAttribute('aria-selected'),
        document.getElementById(tab.getAttribute('aria-controls'))?.getAttribute('aria-labelledby'),
      ])`), [[id + '-tab', 'true', id + '-tab']]);
    };
    async function capture(filename) {
      await run('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))');
      const { data } = await window.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(page.scratch, filename + '.png'), Buffer.from(data, 'base64'));
      assert.deepEqual(await run(`[ getComputedStyle(document.documentElement).colorScheme,
        getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color,
        document.scrollingElement.scrollWidth <= innerWidth ]`),
      ['dark', 'rgb(15, 17, 21)', 'rgb(230, 230, 230)', true], filename);
    }
    const window = await open('#/second/home');
    await until('document.querySelector(".cfg-block select")?.value === "second" && document.querySelector(".run-toggle")?.textContent.trim() === "停止"');
    const before = await profileFiles();
    await check({ ...page, window, capture, checkCardScroll, checkFormLayout, checkActiveTab });
    assert.deepEqual(await profileFiles(), before, 'Layout checks must leave profile files untouched');
  });
}

layoutTest('dashboard-advanced-help-and-schedule', async ({
  run, until, click, setViewport, selectLanguage, clickDirectory, hover, key, motion,
  window, capture, checkActiveTab, checkCardScroll, checkFormLayout
}) => {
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
  await click('.nav a[href="#/second/advanced"]');
  await until('!!document.querySelector(".advanced-page .page-layout")');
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
  await capture('schedule-wide');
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
    if (width === 360) await capture('schedule-compact');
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
});

layoutTest('settings-config-and-language-layout', async ({
  run, until, click, setViewport, clickDirectory, key, motion, window, capture,
  checkActiveTab, checkCardScroll, checkFormLayout
}) => {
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
  await capture('config-wide');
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
    await setViewport(width);
    const orientation = width >= 1280 ? 'vertical' : 'horizontal';
    await until(`document.querySelector('.config-page [role=tablist]')?.getAttribute('aria-orientation') === '${orientation}'`);
    const sweep = await run(`(() => {
      const page = document.querySelector('.config-page');
      const selects = Array.from(document.querySelectorAll('#config-sweep .add-row select')).slice(0, 3);
      const bounds = selects.map(select => select.getBoundingClientRect().toJSON());
      return { bounds, overflow: page.scrollWidth - page.clientWidth };
    })()`);
    assert.ok(sweep.bounds.length === 3 && sweep.bounds.every(rect => rect.top === sweep.bounds[0].top && rect.width >= 48)
      && sweep.overflow <= 0, `sweep at ${width}px: ${JSON.stringify(sweep)}`);
  }
  for (const width of [360, 780, 1280]) {
    await setViewport(width);
    if (width === 360) await capture('config-compact');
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
});

webTest(__filename, 'calendar-settings-and-update', async ({
  open, run, until, click, setViewport, clickDirectory, key, openPicker, root, scratch
}) => {
  const checkFormLayout = formLayout({ setViewport, until, run });
  const window = await open('#/account/settings');
  await until('!!document.querySelector("#adbIP:enabled")');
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
  await until('document.querySelector("#schedule-daily")?.offsetWidth > 0 && !!document.querySelector(".date-time-trigger")');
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

  await setViewport(360, 640);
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
});
