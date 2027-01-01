'use strict';

const assert = require('node:assert/strict');

// Runs in the isolated renderer. Hold only the matching reply before the app receives
// it. The server, file writes, pushes and replies for other requests remain real.
function holdNextName() {
  const send = WebSocket.prototype.send;
  window.nameReplies ??= {};
  WebSocket.prototype.send = function (data) {
    const request = JSON.parse(data);
    if (request.f === 'set' && request.v.key === 'name') {
      WebSocket.prototype.send = send;
      const socket = this;
      const entry = { topic: request.t, id: request.i };
      window.nameReplies[request.v.value] = entry;
      const receive = socket.onmessage;
      socket.onmessage = event => {
        const frame = JSON.parse(event.data);
        if (frame.i !== request.i) return receive.call(socket, event);
        socket.onmessage = receive;
        entry.status = frame.e ? 'error' : frame.r.type;
        entry.revision = frame.r?.snapshot?._revision;
        entry.release = () => {
          delete entry.release;
          receive.call(socket, event);
        };
      };
    }
    return send.call(this, data);
  };
}

async function checkRenameReplies({ run, until, click, rename, cancelRename, read, peer, changeAddress, localWrite, externalName }) {
  const dialog = 'dialog[open]';
  const previousSecond = (await read('second')).name;
  async function route(dir) {
    await run(`location.hash = '#/${dir}/settings'`);
    await until(`document.querySelector('.cfg-block select').value === '${dir}' &&
      !document.querySelector('dialog[open]') && !!document.querySelector('#adbIP:enabled')?.value`);
  }
  async function submit(dir, name, status = 'ack', field = null) {
    await run(`(${holdNextName})()`);
    if (field) await typeName(field, name, true);
    else await click(dialog + ' button[type=submit]');
    const slot = `window.nameReplies[${JSON.stringify(name)}]`;
    await until(`!!${slot}?.release`);
    assert.equal(await run(slot + '.topic'), 'ConfigArg:' + dir);
    assert.equal(await run(slot + '.status'), status);
    if (!field) await checkDialog(name, true);
    console.log('HELD_NAME', await run(slot + '.id'), dir, name, status);
    return async () => {
      assert.equal(await run('!!' + slot + '.release'), true, 'the original reply is still held');
      await run(slot + '.release()');
      console.log('RELEASE_NAME', dir, name, status);
    };
  }
  async function typeName(field, value, blur = false) {
    await run(`(() => {
      const el = ${field};
      el.focus();
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (${blur}) el.blur();
    })()`);
  }
  async function checkDialog(name, busy) {
    assert.deepEqual(await run(`(() => {
      const d = document.querySelector('dialog[open]');
      return [d?.querySelector('input').value, d?.querySelector('form').ariaBusy,
        ...Array.from(d?.querySelectorAll('button') ?? [], b => b.ariaDisabled)];
    })()`), [name, String(busy), String(busy), String(busy)]);
  }
  async function checkFiles(name, second = previousSecond) {
    assert.equal((await read('account')).name, name);
    assert.equal((await read('second')).name, second);
    const expected = [name + '（account）', second === 'second' ? second : second + '（second）'];
    const labels = await peer.webContents.executeJavaScript(`new Promise(resolve => {
      const deadline = performance.now() + 3000;
      function check() {
        const names = ['account', 'second'].map(dir =>
          document.querySelector('.cfg-block select option[value="' + dir + '"]')?.textContent);
        if (names.every((v, i) => v === ${JSON.stringify(expected)}[i]) || performance.now() > deadline)
          resolve(names);
        else setTimeout(check, 20);
      }
      check();
    })`);
    assert.deepEqual(labels, expected);
  }

  for (const [name, action] of [
    ['192.0.2.33', 'button'], ['old keyboard', 'key'], ['old keep', 'keep'], ['old same', 'reopen'],
    ['old stale', 'merge'], ['reject rename', 'error'], ['old submit', 'submit']
  ]) {
    await route('account');
    const before = (await read('account')).name;
    await rename(name);
    if (action === 'merge') {
      await changeAddress('192.0.2.71');
      await until('document.querySelector("#adbIP").value === "192.0.2.71"');
    }
    const status = action === 'error' ? action : 'ack';
    const releaseOld = await submit('account', name, status);
    await route('second');
    if (action === 'reopen') await route('account');
    await rename('second only');
    await checkDialog('second only', false);
    if (action === 'button' || action === 'key') {
      await cancelRename(action === 'key');
      await releaseOld();
      assert.equal(await run('!!document.querySelector("dialog[open]")'), false);
    } else if (action === 'submit') {
      const releaseNew = await submit('second', 'second only');
      await releaseOld();
      await checkDialog('second only', true);
      await click(dialog + ' button[type=button]');
      await checkDialog('second only', true);
      await releaseNew();
      await until('!document.querySelector("dialog[open]")');
    } else {
      await releaseOld();
      await checkDialog('second only', false);
      await cancelRename(false);
    }
    const expected = status === 'ack' ? name : before;
    await checkFiles(expected, action === 'submit' ? 'second only' : previousSecond);
    await route('account');
    if (action === 'merge') {
      await until('document.querySelector("#adbIP")?.value === "192.0.2.71"');
    }
    assert.equal(await run('document.querySelector(".cfg-block select").selectedOptions[0].textContent'),
      expected + '（account）');
    assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  }
  // A stale reply arriving after navigation belongs only to its original profile.
  await rename('held conflict');
  await externalName('outside rename');
  const releaseConflict = await submit('account', 'held conflict', 'conflict');
  await route('second');
  await rename('second unaffected');
  await releaseConflict();
  await checkDialog('second unaffected', false);
  await cancelRename(false);
  await route('account');
  await until('!!document.querySelector("aside[role=alert] .primary")');
  await click('aside[role=alert] button:not(.primary)');
  assert.equal((await read('account')).name, 'outside rename');
  assert.equal((await read('second')).name, 'second only');
  // A later input belongs to a different draft even when it edits the same key.
  await run("location.hash = '#/account/advanced'");
  await until('!!document.querySelector(".adv-row")');
  const field = `[...document.querySelectorAll('.adv-row')].find(r =>
    r.querySelector('.k label').textContent.trim() === 'name').querySelector('input')`;
  const releaseForm = await submit('account', 'old form', 'ack', field);
  await typeName(field, 'later input', true);
  await changeAddress('192.0.2.72');
  await releaseForm();
  await localWrite('set', p => p.value === 'later input');
  await until(`${field}.value === 'later input' && !document.querySelector('aside[role=alert]')`);
  await checkFiles('later input', 'second only');
  assert.equal((await read('account')).adbIP, '192.0.2.72');

  await route('account');
  await rename('first submit');
  const release = await submit('account', 'first submit');
  await typeName("document.querySelector('dialog[open] input')", 'edited while saving');
  await release();
  await checkDialog('edited while saving', false);
  await checkFiles('first submit', 'second only');
  const finish = await submit('account', 'edited while saving');
  await finish();
  await until('!document.querySelector("dialog[open]")');
  await checkFiles('edited while saving', 'second only');
  console.log('RENAME_REPLIES_OK');

  const nameInput = "document.querySelector('dialog[open] input')";
  const submitButton = 'dialog[open] button[type=submit]';
  async function reopened(first, next, queued, external = false) {
    const other = (await read('second')).name;
    const before = (await read('account')).name;
    const failed = first === 'reject rename';
    const visible = failed ? before : first;
    await rename(first);
    const release = await submit('account', first, failed ? 'error' : 'ack');
    const written = await run(`window.nameReplies[${JSON.stringify(first)}].revision`);
    if (!failed) assert.equal(typeof written, 'string');
    await route('second');
    await route('account');
    await until(`document.querySelector('.cfg-block select').selectedOptions[0].textContent === '${visible}（account）'`);
    await rename();
    await checkDialog(visible, false);
    await typeName(nameInput, next);
    let latest = written;
    if (external) {
      latest = (await changeAddress('192.0.2.84')).result.snapshot._revision;
      await checkFiles(visible, other);
    }
    if (queued) {
      await click(submitButton);
      await checkDialog(next, true);
    }
    await release();
    if (!queued) {
      await checkDialog(next, false);
      await click(submitButton);
    }
    const reply = await localWrite('set', p => p.value === next);
    const matches = failed || reply.params.revision === latest;
    console.log('REOPEN', first, visible, next, queued, reply.result.type, 'matching revision', matches);
    assert.equal(matches, true);
    assert.equal(reply.result.type, 'ack');
    await until('!document.querySelector("dialog[open]")');
    if (external) {
      assert.equal(reply.result.snapshot.adbIP, '192.0.2.84');
      assert.equal((await read('account')).adbIP, '192.0.2.84');
    }
    await checkFiles(next, other);
    await until(`document.querySelector('.cfg-block select').selectedOptions[0].textContent === '${next}（account）'`);
    assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  }

  await reopened('earlier', 'later', false);
  await reopened('early queued', 'later queued', true);
  await rename('later queued');
  await click(submitButton);
  await until('!document.querySelector("dialog[open]")');
  await checkFiles('later queued', 'second only');
  await reopened('another queued', 'after same name', true);
  await reopened('reject rename', 'after rejection', false);
  await reopened('before peer', 'stale later', false, true);

  // The newer directory can finish first, even when either write fails.
  for (const [first, second] of [['one', 'two'], ['reject rename', 'two again'], ['one again', 'reject rename']]) {
    const oldName = (await read('account')).name;
    await route('account');
    await rename(first);
    const old = await submit('account', first, first === 'reject rename' ? 'error' : 'ack');
    await route('second');
    await rename(second);
    const recent = await submit('second', second, second === 'reject rename' ? 'error' : 'ack');
    await recent();
    if (second === 'reject rename') {
      await checkDialog(second, false);
      await typeName(nameInput, 'corrected');
    } else {
      await until('!document.querySelector("dialog[open]")');
      await rename('corrected');
    }
    await old();
    await checkDialog('corrected', false);
    if (second === 'reject rename') {
      const finish = await submit('second', 'corrected');
      await finish();
      await until('!document.querySelector("dialog[open]")');
    } else await cancelRename(false);
    await checkFiles(first === 'reject rename' ? oldName : first, second === 'reject rename' ? 'corrected' : second);
  }
  await route('account');
  console.log('REOPEN_REVISIONS_OK');

  // A text edit can finish without a write. Count requests, not just successful replies.
  await run(`(() => {
    const send = WebSocket.prototype.send;
    window.textWrites = [];
    WebSocket.prototype.send = function (data) {
      const request = JSON.parse(data);
      if (request.f === 'set') window.textWrites.push(request.v);
      return send.call(this, data);
    };
  })()`);
  async function advanced() {
    await run("location.hash = '#/account/advanced'");
    await until('!!document.querySelector(".adv-row")');
    return await run(field + '.value');
  }
  async function revert(original, target = field, blur = true) {
    await until(`(() => { const el = ${target}; el.focus(); return document.activeElement === el; })()`);
    // Both input events are synchronous, before the debounce can fire.
    await run(`(() => {
      const el = ${target};
      el.focus();
      for (const value of ['temporary', ${JSON.stringify(original)}]) {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (${blur}) el.blur();
    })()`);
  }
  async function cleanRevert(address, renameFirst) {
    let original = await advanced();
    if (renameFirst) {
      original = 'new name';
      await typeName(field, original, true);
      const saved = await localWrite('set', p => p.value === original);
      assert.equal(saved.result.type, 'ack');
      assert.equal((await read('account')).name, original);
    }
    const count = await run('window.textWrites.length');
    await revert(original);
    await route('account');
    await changeAddress(address);
    await until(`document.querySelector('#adbIP').value === '${address}' || !!document.querySelector('aside[role=alert]')`);
    const actual = await run(`[document.querySelector('#adbIP').value,
      !!document.querySelector('aside[role=alert]'), window.textWrites.length]`);
    console.log('REVERT', original, address, actual, 'writes before', count);
    assert.deepEqual(actual, [address, false, count]);
    assert.equal((await read('account')).name, original);
    assert.equal(await peer.webContents.executeJavaScript('document.querySelector("#adbIP").value'), address);
  }
  await cleanRevert('192.0.2.85', false);
  await cleanRevert('192.0.2.86', true);

  const original = await advanced();
  await typeName("document.querySelector('.adv-row textarea')", '["other draft"]');
  await revert(original);
  await changeAddress('192.0.2.87');
  await until(`${field.replace("'name'", "'adbIP'")}.value === '192.0.2.87'`);
  assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  await route('account');
  await advanced();
  assert.equal(await run('document.querySelector(".adv-row textarea").value'), '["other draft"]');
  assert.equal(await run('window.textWrites.length'), 1);
  await run(`document.querySelector('.adv-row textarea').parentElement.querySelector('button:last-child').click()`);

  // The original value now represents a real change because a write is in flight.
  const releaseWrite = await submit('account', 'pending name', 'ack', field);
  await typeName(field, original, true);
  assert.equal((await read('account')).name, 'pending name');
  assert.equal(await run('window.textWrites.length'), 2);
  await run(`(${holdNextName})()`);
  await releaseWrite();
  await until('!!window.nameReplies["new name"]?.release');
  assert.equal(await run('window.nameReplies["new name"].status'), 'ack');
  assert.equal(await run('window.textWrites[2].revision === window.nameReplies["pending name"].revision'), true);
  console.log('HELD_NAME', await run('window.nameReplies["new name"].id'), 'account', original, 'ack');
  await run('window.nameReplies["new name"].release()');
  console.log('RELEASE_NAME account', original, 'ack');
  await checkFiles(original, (await read('second')).name);
  await route('account');
  await changeAddress('192.0.2.88');
  await until('document.querySelector("#adbIP").value === "192.0.2.88"');
  assert.equal(await run('window.textWrites.length'), 3);
  // Restoring a different text key must not pin a stale value over a real peer edit.
  await advanced();
  const addressField = field.replace("'name'", "'adbIP'");
  await revert('192.0.2.88', addressField);
  await changeAddress('192.0.2.89');
  await until(`${addressField}.value === '192.0.2.89' && !document.querySelector('aside[role=alert]')`);
  assert.equal(await run('window.textWrites.length'), 3);
  // An optimistic value shown by another editor is safe to release only after its acknowledgement.
  await route('account');
  await rename('pending dialog');
  const releaseDialog = await submit('account', 'pending dialog');
  await route('second');
  await route('account');
  assert.equal(await advanced(), 'pending dialog');
  const count = await run('window.textWrites.length');
  await revert('pending dialog');
  await route('account');
  await releaseDialog();
  await changeAddress('192.0.2.90');
  await until(`document.querySelector('#adbIP').value === '192.0.2.90' || !!document.querySelector('aside[role=alert]')`);
  const after = await run(`[document.querySelector('#adbIP').value,
    !!document.querySelector('aside[role=alert]'), window.textWrites.length]`);
  console.log('REVERT_PENDING', after, 'writes before', count);
  assert.deepEqual(after, ['192.0.2.90', false, count]);

  // A failed optimistic change cannot confirm the user's independently entered text.
  await rename('reject rename');
  const reject = await submit('account', 'reject rename', 'error');
  await route('second');
  await route('account');
  assert.equal(await advanced(), 'reject rename');
  await revert('reject rename', field, false);
  await reject();
  await run(field + '.blur()');
  await changeAddress('192.0.2.91');
  await until(`${addressField}.value === '192.0.2.91'`);
  assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  assert.equal(await run(field + '.value'), 'reject rename');
  assert.equal((await read('account')).name, 'pending dialog');
  assert.equal(await run('window.textWrites.length'), count + 1);
  await revert('pending dialog');
  await until(`${field}.value === 'pending dialog'`);
  console.log('REVERT_REJECTION_OK');
  console.log('TEXT_REVERT_OK');
}

module.exports = { checkRenameReplies };
