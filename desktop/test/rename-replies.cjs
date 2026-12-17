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
        entry.release = () => {
          delete entry.release;
          receive.call(socket, event);
        };
      };
    }
    return send.call(this, data);
  };
}

async function checkRenameReplies({ run, until, click, rename, cancelRename, read, peer, changeAddress }) {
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
    ['old stale', 'conflict'], ['reject rename', 'error'], ['old submit', 'submit']
  ]) {
    await route('account');
    const before = (await read('account')).name;
    await rename(name);
    if (action === 'conflict') await changeAddress('192.0.2.71');
    const status = ['conflict', 'error'].includes(action) ? action : 'ack';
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
    if (action === 'conflict') {
      await until('!!document.querySelector("aside[role=alert] .primary")');
      await click('aside[role=alert] button:not(.primary)');
      await until('document.querySelector("#adbIP")?.value === "192.0.2.71"');
    }
    assert.equal(await run('document.querySelector(".cfg-block select").selectedOptions[0].textContent'),
      expected + '（account）');
    assert.equal(await run('!!document.querySelector("aside[role=alert]")'), false);
  }
  // A later input belongs to a different draft even when it edits the same key.
  await run("location.hash = '#/account/advanced'");
  await until('!!document.querySelector(".adv-row")');
  const field = `[...document.querySelectorAll('.adv-row')].find(r =>
    r.querySelector('.k').firstChild.textContent.trim() === 'name').querySelector('input')`;
  const releaseForm = await submit('account', 'old form', 'ack', field);
  await typeName(field, 'later input', true);
  await changeAddress('192.0.2.72');
  await releaseForm();
  await until('!!document.querySelector("aside[role=alert] .primary")');
  assert.equal(await run(field + '.value'), 'later input');
  await checkFiles('old form', 'second only');
  await click('aside[role=alert] button:not(.primary)');
  await until(`${field}.value === 'old form'`);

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
}

module.exports = { checkRenameReplies };
