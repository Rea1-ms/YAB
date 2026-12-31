'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { watchConfigWrites } = require('./config-writes.cjs');
const { webTest } = require('./web-test.cjs');

webTest(__filename, 'config-navigation', async ({
  open, run, until, click, profileFiles, openPicker, key, selectProfile
}) => {
  await open();
  await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
  const window = await open('#/second/home');
  await until('document.querySelector(".cfg-block select")?.value === "second" && document.querySelector(".run-toggle")?.textContent.trim() === "停止"');
  const before = await profileFiles();
  for (const page of ['home', 'schedule', 'config', 'game', 'settings', 'advanced']) {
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
    if (page === 'game') {
      await until('!!document.querySelector("#calendar:not([hidden])")');
      await click('#coupons-tab');
      await until('!!document.querySelector("#coupons:not([hidden])")');
    }
  }
  assert.deepEqual(await profileFiles(), before, 'Navigation must not rewrite profile files');
  // Changing the selector on the global page explicitly selects that profile.
  await click('.global-nav a[href="#/update"]');
  await until('location.hash === "#/update"');
  await openPicker('.cfg-block select');
  await until('document.activeElement.matches(".cfg-block option[value=second]")');
  await key('ArrowUp', 38);
  await until('document.activeElement.matches(".cfg-block option[value=account]")');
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
});

webTest(__filename, 'recover-invalid-number', async ({open,until,click,run,profileFiles})=>{
  const window = await open('#/account/advanced');
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until('!!document.querySelector(".adv-row input[type=number]")');
  const before=await profileFiles();
  const selector='.adv-row input[type=number]';
  const previous=await run(`(() => {
    const input=document.querySelector('${selector}');
    const value=input.value;
    input.focus(); input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();
    return value;
  })()`);
  assert.notEqual(previous,'');
  await until('document.body.textContent.includes("有效数字")');
  await click('.nav a[href="#/account/home"]');
  await until('!!document.querySelector(".run-toggle")');
  await click('.nav a[href="#/account/advanced"]');
  await until(`!!document.querySelector('${selector}')`);
  assert.equal(await run(`document.querySelector('${selector}').value`),'');
  assert.deepEqual(await profileFiles(),before);
});
webTest(__filename, 'update-page-rename', async ({ open, until, click, run }) => {
  await open('#/update');
  await until('document.querySelector(".cfg-block select")?.value === "account"');
  await click('.cfg-toggle');
  await until('!!document.querySelector(".cfg-btns button:nth-child(2):enabled")');
  await click('.cfg-btns button:nth-child(2)');
  await until('!!document.querySelector("dialog[open] input")');
  await run(`(() => {
    const input = document.querySelector('dialog[open] input');
    input.value = '更新页改名';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('dialog[open] button[type=submit]');
  await until('!document.querySelector("dialog[open]") && document.querySelector(".cfg-block option:checked")?.textContent.includes("更新页改名")');
  await open('#/account/home');
  await until('document.querySelector(".cfg-block option:checked")?.textContent.includes("更新页改名")');
});
webTest(__filename, 'story-save-before-launch', async ({
  open, run, until, click, profileFiles, scratch
}) => {
  const window = await open();
  await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
  const before = await profileFiles();
  const storyCard = '#schedule-panel-proceedPlot';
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
});

webTest(__filename, 'narrow-shop-and-task-controls', async ({
  open, run, until, click, hover, setViewport, motion
}) => {
  const window = await open('#/account/config');
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until('document.hasFocus() && !!document.querySelector("#config-shops-tab")');
  await setViewport(390, 620);
  await motion('reduce');
  await click('#config-shops-tab');
  const shopNumber = '#config-panel-shopPriority input[type=number]';
  await until(`!!document.querySelector('${shopNumber}:enabled')`);
  await click('#config-panel-arenaShopPriority > .head');
  await until('!!document.querySelector("#config-panel-arenaShopPriority .body")');
  // 等新增卡片完成展开和自动定位，再模拟用户滚动到第一家商店的输入框。
  await until(`document.querySelector('.config-page').scrollTop > 0 &&
    !document.querySelector('#config-panel-arenaShopPriority').getAnimations({ subtree: true }).length`);
  await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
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
  await window.webContents.debugger.sendCommand('Network.enable');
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
});

webTest(__filename, 'profile-and-help-notices', async ({
  open, run, until, click, profileFiles, setViewport, scratch, selectLanguage, clickDirectory
}) => {
  await open();
  await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
  await until(`localStorage.getItem('yab.seen.help') && localStorage.getItem('yab.seen.account.tasks')`);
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
  await until(`!!${lesson}`);
  assert.equal(await run('document.querySelector("#config-shops").childElementCount'), 0, 'unvisited shop controls are not mounted');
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
  await until(`!!document.querySelector('#config-shops-tab.attention')`);
  await click('#config-shops-tab');
  await until(`!!document.querySelector('#config-panel-shopPriority [role=status]')`);
  assert.equal(await run(`!!${badge}`), false, 'reopening does not revive read notices');
  await until(`!!${pendingReviews}`);
  oldProfile.CommonShopList = [0, 1];
  await fs.writeFile(reviewFile, JSON.stringify(oldProfile));
  await open('#/account/config');
  await until(`!!document.querySelector('#config-shops-tab.unread') && !document.querySelector('#config-daily-tab.unread') && !!${badge}`);
  await click('#config-shops-tab');
  await until(`!${arena} && !${regular} && !${badge}`);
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
});

webTest(__filename, 'plugin-notices-and-history', async ({
  open, run, until, click, scratch, root
}) => {
  await open();
  await until('location.hash === "#/account/home" && !!document.querySelector(".run-toggle")');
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
});
