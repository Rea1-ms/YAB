'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { webTest } = require('./web-test.cjs');

// Build only the controls. The first case's directory lives until node:test's file-level teardown.
let bundle;
async function buildComponents(scratch) {
  const root = path.resolve(__dirname, '../../webapp');
  const fromWebapp = createRequire(path.join(root, 'package.json'));
  const { build } = await import(pathToFileURL(fromWebapp.resolve('vite')).href);
  await build({
    root, publicDir: false, logLevel: 'warn', resolve: { dedupe: ['svelte'] },
    build: {
      outDir: scratch, emptyOutDir: false,
      lib: { entry: path.join(__dirname, 'web-components-entry.mjs'), formats: ['iife'],
        name: 'Controls', fileName: () => 'controls.js', cssFileName: 'controls' },
    },
  });
  const file = path.join(scratch, 'index.html');
  await fs.writeFile(file, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="controls.css">'
    + '<main></main><script src="controls.js"></script>');
  return file;
}

function componentTest(name, component, props, check) {
  webTest(__filename, name, async page => {
    await page.open();
    await page.motion('reduce');
    await page.run(`(() => {
      window.calls = [];
      Controls.mount(Controls.${component}, { target: document.querySelector('main'), props: ${props} });
    })()`);
    await check(page);
  }, scratch => bundle ??= buildComponents(scratch));
}

componentTest('conflict-sensitive-comparison', 'ConflictPanel', `{
  dir:'account', rows:[{ key:'push_onepush',base:'private-before',latest:'private-new',mine:'private-edit'},
    { key:'custom',base:{token:'private-nested'},latest: 11,mine: 22 }],onresolve:keep=>calls.push(keep)
}`,async ({run,until,click})=>{
  await click('aside summary');
  await until('document.querySelector("aside details[open]")?.textContent.includes("22")');
  const text=await run('document.querySelector("aside").textContent');
  assert.match(text,/push_onepush/);
  assert.match(text,/11/);
  assert.doesNotMatch(text,/private-/);
  await click('aside button.primary');
  assert.deepEqual(await run('calls'),[true]);
});
componentTest('field-failure-and-retry', 'TextField', `{
  value: 'original', onSave: value => {
    calls.push(value);
    return new Promise(resolve => { window.finish = resolve; });
  }
}`, async ({ run, until, click }) => {
  const edit = value => run(`(() => {
    const input = document.querySelector('input');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  })()`);
  await until('document.querySelector("input")?.value === "original"');
  await edit('first');
  await until('calls.length === 1');
  await edit('second');
  assert.deepEqual(await run('calls'), ['first']);
  await run('finish(true)');
  await until('calls.length === 2');
  await run('finish(false)');
  await until('!!document.querySelector(".feedback.failed button")');
  assert.equal(await run('document.querySelector("input").value'), 'second');
  await click('.feedback.failed button');
  await until('calls.length === 3');
  await run('finish(true)');
  await until('!document.querySelector(".feedback.failed")');
  assert.deepEqual(await run('calls'), ['first', 'second', 'second']);
});

componentTest('modal-pending-confirmation', 'Modal', `{
  title: '保存修改', open: true, onconfirm: () => {
    calls.push('confirmed');
    return new Promise(resolve => { window.finish = resolve; });
  }
}`, async ({ click, run, until, key }) => {
  await until('!!document.querySelector("dialog:modal")');
  await click('button[type=submit]');
  await until('document.querySelector("form").ariaBusy === "true"');
  await click('button[type=submit]');
  await click('button[type=button]');
  assert.deepEqual(await run('[document.querySelector("dialog").open, calls]'), [true, ['confirmed']]);
  await run('finish()');
  await until('document.querySelector("form").ariaBusy === "false"');
  await key('Escape', 27);
  await until('!document.querySelector("dialog[open]")');
});

componentTest('date-picker-leap-day', 'DateTimePicker', `{
  label: '下次执行', value: '2028-02-28T14:35', oncommit: value => calls.push(value)
}`, async ({ click, run, until, key }) => {
  async function chooseLeapDay() {
    await click('.date-time-trigger');
    await until('document.activeElement.dataset.day === "2028-02-28"');
    await key('ArrowRight', 39);
    await until('document.activeElement.dataset.day === "2028-02-29"');
    await key('Enter', 13);
    await until('document.querySelector(".calendar-day.selected").dataset.day === "2028-02-29"');
  }
  await chooseLeapDay();
  await key('Escape', 27);
  await until('!document.querySelector(":popover-open") && document.activeElement.matches(".date-time-trigger")');
  assert.deepEqual(await run('calls'), []);
  await chooseLeapDay();
  await click('.date-time-panel button[type=submit]');
  await until('!document.querySelector(":popover-open")');
  assert.deepEqual(await run('calls'), ['2028-02-29T14:35']);
});
