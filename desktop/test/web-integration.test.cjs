'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { watchConfigWrites } = require('./config-writes.cjs');
const { webTest } = require('./web-test.cjs');

function withSettingsPeer(name, check) {
  webTest(__filename, name, async page => {
    const { open, until, scratch, url, BrowserWindow } = page;
    const window = await open('#/account/settings');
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
      const ready = '!!document.querySelector("#adbIP:enabled")?.value';
      for (let attempt = 0; attempt < 150; attempt++) {
        if (await peer.webContents.executeJavaScript(ready)) break;
        await sleep(30);
      }
      assert.ok(await peer.webContents.executeJavaScript(ready), 'peer did not receive account settings');
      const read = async dir => JSON.parse(await fs.readFile(path.join(scratch, 'config', dir, 'config.json'), 'utf8'));
      peer.webContents.debugger.attach('1.3');
      const peerWrite = await watchConfigWrites(peer.webContents.debugger);
      const localWrite = await watchConfigWrites(window.webContents.debugger);
      async function changeAddress(address) {
        await peer.webContents.executeJavaScript(input(address));
        const reply = await peerWrite('set', params => params.key === 'adbIP' && params.value === address);
        assert.equal((await read('account')).adbIP, address);
        assert.equal(reply.result.type, 'ack');
        return reply;
      }
      await check({ ...page, peer, peerWrite, input, localWrite, read, changeAddress });
    } finally {
      peer.destroy();
    }
  });
}

withSettingsPeer('profile-conflicts-and-late-replies', async ({
  run, until, click, scratch, key, selectProfile, peer, peerWrite, input, localWrite, read, changeAddress
}) => {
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
  const peerAddress = await changeAddress('192.0.2.50');
  await until('document.querySelector("#adbIP").value === "192.0.2.50"');
  await click('dialog[open] button[type=submit]');
  const merged = await localWrite('set', params => params.value === 'stale');
  assert.equal(merged.params.revision, peerAddress.result.snapshot._revision);
  assert.equal(merged.result.type, 'ack');
  assert.equal(merged.result.snapshot.adbIP, '192.0.2.50');
  await until('!document.querySelector("dialog[open]") && !document.querySelector("aside[role=alert]")');

  await rename('local name');
  const inPeer = script => peer.webContents.executeJavaScript(script);
  await inPeer(`location.hash = '#/account/advanced'`);
  const peerName = `[...document.querySelectorAll('.adv-row')].find(row => row.querySelector('.k label').textContent === 'name')?.querySelector('input')`;
  for (let attempt = 0; attempt < 150 && !await inPeer(`!!${peerName}`); attempt++) await sleep(30);
  await inPeer(`(() => { const el = ${peerName}; el.focus(); el.value = 'peer name'; el.dispatchEvent(new Event('input', {bubbles:true})); el.blur(); })()`);
  assert.equal((await peerWrite('set', p => p.value === 'peer name')).result.type, 'ack');
  await click('dialog[open] button[type=submit]');
  await until('!document.querySelector("dialog[open]") && !!document.querySelector("aside[role=alert] .primary")');
  await click('aside[role=alert] summary');
  const warning = await run('document.querySelector("aside[role=alert]").innerText');
  for (const value of ['stale', 'peer name', 'local name']) assert.ok(warning.includes(value));
  assert.equal((await read('account')).name, 'peer name');
  await click('aside[role=alert] button:not(.primary)');
  await inPeer(`location.hash = '#/account/settings'`);
  for (let attempt = 0; attempt < 150 && !await inPeer(`!!document.querySelector('#adbIP:enabled')`); attempt++) await sleep(30);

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
        r.querySelector('.k label').textContent.trim() === 'name');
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
  await until(`[...document.querySelectorAll('.adv-row')].some(row => row.querySelector('.k label').textContent === 'adbIP' && row.querySelector('input')?.value === '192.0.2.69')`);
  assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  await click('.nav a[href="#/account/home"]');
  await until('!!document.querySelector(".run-toggle")');
  await click('.nav a[href="#/account/advanced"]');
  await until('!!document.querySelector(".adv-row textarea")');
  assert.equal(await run('document.querySelector(".adv-row textarea").value'), '["pending"]');
  await run(`document.querySelector('.adv-row textarea').parentElement.querySelector('button:last-child').click()`);
  await run("location.hash = '#/account/settings'");
  await until('document.querySelector("#adbIP")?.value === "192.0.2.69"');
  console.log('RENAME_SOURCES_OK');
  const { checkRenameReplies } = require('./rename-replies.cjs');
  const externalName = async name => fs.writeFile(file, JSON.stringify({ ...await read('account'), name }));
  await checkRenameReplies({ run, until, click, rename, cancelRename, read, peer, changeAddress, localWrite, externalName });

  await run("location.hash = '#/account/config'");
  await until('!!document.querySelector("[aria-controls=config-sweep]")');
  await click('[aria-controls=config-sweep]');
  // 放弃冲突时表单会重新挂载，按标签查找当前控件。
  const hard = `Array.from(document.querySelectorAll('#config-sweep label'))
    .find(label => label.textContent.trim() === '困难关卡扫荡')?.control`;
  await until(`!!${hard}?.value`);
  async function sweep(value) {
    await run(`(() => {
      const el = ${hard};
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
  await until(`${hard}?.value === '${priority}' && !document.querySelector('aside[role=alert]')`);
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
  await until(`${hard}?.value === '${priority}'`);
});

function edit(selector, value) {
  return `(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.focus();
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.blur();
  })()`;
}

withSettingsPeer('independent-drafts-follow-profile-updates', async ({
  run, until, click, changeAddress, profileFiles, motion
}) => {
  const before = await profileFiles();
  await motion('reduce');
  async function expectProfile(address) {
    await click('#profile-settings-tab');
    await until(`document.querySelector('#adbIP')?.value === '${address}' || !!document.querySelector('aside[role=alert]')`);
    assert.deepEqual(await run(`[document.querySelector('#adbIP').value, !!document.querySelector('aside[role=alert]')]`),
      [address, false], 'an independent form must not pin an old profile revision');
  }

  // Invalid local input stays editable while another window saves a real profile revision.
  await click('#global-settings-tab');
  await until('!!document.querySelector("#web-listen-port:enabled")');
  await run(edit('#web-listen-port', '65536'));
  await until('!!document.querySelector("#web-port-error")');
  await changeAddress('192.0.2.71');
  await expectProfile('192.0.2.71');
  await click('#global-settings-tab');
  assert.equal(await run('document.querySelector("#web-listen-port").value'), '65536');

  await click('.nav a[href="#/account/schedule"]');
  await until('!!document.querySelector("#schedule-daily .editor-toggle")');
  await click('#schedule-daily .editor-toggle');
  await click('.editor > div:first-child > button');
  const hour = '.editor .hms-row:last-of-type input';
  await run(edit(hour, '17'));
  await click('.nav a[href="#/account/settings"]');
  await until('!!document.querySelector("#profile-settings-tab")');
  await click('.nav a[href="#/account/schedule"]');
  await until('!!document.querySelector(".editor .hms-row input")');
  await changeAddress('192.0.2.72');
  assert.equal(await run(`document.querySelector('${hour}').value`), '17');
  await click('.editor-foot button:not(.primary)');
  await until('!document.querySelector(".editor")');
  await click('.nav a[href="#/account/settings"]');
  await until('!!document.querySelector("#profile-settings-tab")');
  await expectProfile('192.0.2.72');
  const after = await profileFiles();
  const account = 'account/config.json';
  assert.deepEqual(JSON.parse(after[account]), { ...JSON.parse(before[account]), adbIP: '192.0.2.72' });
  assert.deepEqual({ ...after, [account]: before[account] }, before, 'cancelled schedule changes stay off disk');
});

// Force the server to reject only the first switch request. Hold that actual error by
// request id, allowing another row's successful push and acknowledgement through.
function delayRejectedSwitch() {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    const request = JSON.parse(data);
    if (request.f !== 'set_event') return send.call(this, data);
    WebSocket.prototype.send = send;
    const receive = this.onmessage;
    this.onmessage = event => {
      const reply = JSON.parse(event.data);
      if (reply.i !== request.i) return receive.call(this, event);
      this.onmessage = receive;
      window.rejection = { error: reply.e, release: () => receive.call(this, event) };
    };
    request.v.patch.invalid = true;
    return send.call(this, JSON.stringify(request));
  };
}

function scheduleTest(name, check) {
  webTest(__filename, name, async page => {
    await page.open('#/account/schedule');
    await page.motion('reduce');
    await page.setViewport(1440);
    await page.until('document.querySelectorAll("#schedule-daily td.function-name").length > 1');
    const events = async () => JSON.parse(await fs.readFile(path.join(page.scratch, 'config/account/event.json'), 'utf8'));
    const before = await page.profileFiles();
    await check({ ...page, events, initial: JSON.parse(before['account/event.json']) });
    const after = await page.profileFiles();
    delete before['account/event.json'];
    delete after['account/event.json'];
    assert.deepEqual(after, before, 'schedule operations must stay in the active event file');
  });
}

scheduleTest('schedule-out-of-order-failure', async ({ run, until, initial, events }) => {
  const rows = await run(`Array.from(document.querySelectorAll('#schedule-daily td.function-name'), cell => cell.textContent)`);
  const [a, b] = rows.map(name => initial.find(row => row.func_name === name));
  const switches = 'document.querySelectorAll("#schedule-daily tbody [role=switch]")';
  const batch = 'document.querySelector("#schedule-daily .toolbar button")';
  const checked = index => `${switches}[${index}].getAttribute('aria-checked') === 'true'`;
  await run(`(${delayRejectedSwitch})()`);
  await run(`${switches}[0].click()`);
  await until('!!window.rejection');
  assert.ok(await run('window.rejection.error'));
  assert.deepEqual(await run(`[${checked(0)}, ${switches}[0].disabled, ${switches}[1].disabled, ${batch}.disabled]`),
    [!a.enabled, true, false, true]);
  await run(`${switches}[1].click()`);
  await until(`!${switches}[1].disabled && (${checked(1)}) === ${!b.enabled} && (${checked(0)}) === ${a.enabled}`);
  await run('window.rejection.release()');
  await until(`!${batch}.disabled && !${switches}[0].disabled && !!document.querySelector('.toast')`);
  assert.deepEqual(await run(`[${checked(0)}, ${checked(1)}]`), [a.enabled, !b.enabled]);
  assert.deepEqual(await events(), initial.map(row => row === b ? { ...row, enabled: !b.enabled } : row));

  for (const [label, enabled] of [['全部禁用', false], ['全部启用', true]]) {
    await run(`Array.from(document.querySelectorAll('#schedule-daily .toolbar button'))
      .find(button => button.textContent.trim() === '${label}').click()`);
    await until(`!${batch}.disabled && Array.from(${switches}).every(el => el.getAttribute('aria-checked') === '${enabled}')`);
    const saved = await events();
    assert.deepEqual(saved, initial.map(row => rows.includes(row.func_name) ? { ...row, enabled } : row));
  }

  const label = `document.querySelector('#schedule-daily .date-time-trigger').getAttribute('aria-label')`;
  const previous = await run(label);
  const start = Math.floor(Date.now() / 1000);
  await run(`Array.from(document.querySelectorAll('#schedule-daily .toolbar button'))
    .find(button => button.textContent.trim() === '刷新执行时间').click()`);
  await until(`!${batch}.disabled && ${label} !== ${JSON.stringify(previous)}`);
  const refreshed = await events();
  const tick = refreshed.find(row => row.func_name === a.func_name).next_tick;
  assert.ok(Number.isInteger(tick) && tick >= start && tick <= Math.floor(Date.now() / 1000));
  assert.deepEqual(refreshed, initial.map(row => rows.includes(row.func_name)
    ? { ...row, enabled: true, next_tick: tick } : row));
});

scheduleTest('schedule-two-window-merge', async ({ BrowserWindow, url, run, until, click, events, initial }) => {
  const peer = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const peerRun = source => peer.webContents.executeJavaScript(source);
  const toggle = '.editor-toggle[id$="-toggle-restart"]';
  const add = '.editor > div:first-child > button';
  const hour = '.editor .hms-row:last-of-type input';
  const restart = async () => (await events()).find(item => item.func_name === 'restart');
  const base = initial.find(item => item.func_name === 'restart');
  async function peerSave(value) {
    await peerRun(`document.querySelector('${toggle}').click()`);
    await peerRun(`document.querySelector('${add}').click()`);
    await peerRun(edit(hour, value));
    await peerRun(`document.querySelector('.editor-foot .primary').click()`);
    for (let count = 0; count < 150; count++) {
      if (await peerRun('!document.querySelector(".editor")')) return;
      await sleep(30);
    }
    assert.fail('peer could not commit schedule');
  }
  try {
    await peer.loadURL(url + '/#/account/schedule');
    for (let count = 0; count < 150; count++) {
      if (await peerRun(`!!document.querySelector('${toggle}')`)) break;
      await sleep(30);
    }
    await click(toggle);
    await click('.editor > div:nth-child(2) > button');
    await run(edit('.editor .range-row:last-of-type input', '4'));
    await peerSave('7');
    await click('.editor-foot .primary');
    await until('!document.querySelector(".editor")');
    const merged = { ...base, daily_reset: [...base.daily_reset, [7, 0, 0]],
      disabled_time_range: [...base.disabled_time_range, [[4, 0, 0], [0, 0, 0]]] };
    assert.deepEqual(await restart(), merged);

    await click(toggle);
    await run(edit(hour, '8'));
    await peerSave('9');
    await click('.editor-foot .primary');
    const panel = 'aside[role=alert]';
    await until(`!!document.querySelector('${panel} .primary')`);
    assert.deepEqual((await restart()).daily_reset, [...merged.daily_reset, [9, 0, 0]]);
    await peerSave('10');
    await click(panel + ' .primary');
    await until(`document.querySelector('${panel}')?.textContent.includes('10')`);
    assert.deepEqual((await restart()).daily_reset.at(-1), [10, 0, 0]);
    await click(panel + ' .primary');
    await until('!document.querySelector(".editor")');
    assert.deepEqual(await restart(), { ...merged, daily_reset: [...base.daily_reset, [8, 0, 0]] });
  } finally {
    peer.destroy();
  }
});

scheduleTest('schedule-group-save', async ({ run, until, click, initial, events }) => {
  const row = 'tr:has(.editor-toggle[id$="-toggle-restart"])';
  await click(row + ' .editor-toggle');
  await click('.editor > div:first-child > button');
  await run(edit('.editor .hms-row:last-of-type input', '7'));
  await click('.editor > div:nth-child(2) > button');
  const range = '.editor .range-row:last-of-type';
  await run(edit(range + ' input', '9'));
  await run(edit(range + ' label:nth-of-type(4) input', '10'));
  assert.deepEqual(await events(), initial, 'editing a grouped draft does not commit partial changes');
  await click('.editor-foot .primary');
  await until('!document.querySelector(".editor")');
  assert.deepEqual(await events(), initial.map(event => event.func_name === 'restart' ? {
    ...event, daily_reset: [...event.daily_reset, [7, 0, 0]],
    disabled_time_range: [...event.disabled_time_range, [[9, 0, 0], [10, 0, 0]]],
  } : event));
});
