import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import { ProfileEditor } from '../src/features/profile/editor.ts';

const start = { _revision: 'A', name: '原名', adbIP: 'localhost', lesson_times: [1, 2] };
const ack = (snapshot) => ({ type: 'ack', snapshot });
function profile(write) {
  const editor = new ProfileEditor('account', write, () => assert.fail('未读到初始版本'));
  editor.receive(start);
  return editor;
}

test('同一配置串行写入，后一次修改使用前一次回执的版本', async () => {
  const sent = [];
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const editor = profile(async (dir, method, params, revision) => {
    sent.push([params.key, revision]);
    if (params.key === 'name') {
      started.resolve();
      return pending.promise;
    }
    return ack({ ...start, name: '新名', adbIP: params.value, _revision: 'C' });
  });
  const first = editor.save('set', { name: '新名' });
  await started.promise;
  const second = editor.save('set', { adbIP: '192.0.2.1' });
  assert.deepEqual(sent, [['name', 'A']]);
  const updated = { ...start, name: '新名', _revision: 'B' };
  editor.receive(updated);
  pending.resolve(ack(updated));
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(sent, [
    ['name', 'A'],
    ['adbIP', 'B'],
  ]);
  editor.receive(updated);
  assert.equal(get(editor.args).adbIP, '192.0.2.1');
  assert.equal(get(editor.conflict), null);
});

for (const keep of [true, false])
  test('外部修改后暂停写入，用户选择' + (keep ? '保留草稿' : '放弃修改'), async () => {
    const remote = { ...start, name: '远端', _revision: 'B' };
    const submitted = [];
    const done = Promise.withResolvers();
    const editor = profile(async (dir, method, params, revision) => {
      submitted.push(revision);
      return ack({ ...remote, adbIP: params.value, _revision: 'C' });
    });
    const stop = editor.generation.subscribe((g) => {
      if (g) done.resolve();
    });
    editor.mark('adbIP');
    editor.receive(remote);
    assert.equal(await editor.save('set', { adbIP: 'usb-test' }), false);
    assert.deepEqual(submitted, []);
    assert.deepEqual(get(editor.conflict).mine, { adbIP: 'usb-test' });
    editor.resolve(keep);
    await done.promise;
    stop();
    assert.deepEqual(submitted, keep ? ['B'] : []);
    assert.equal(get(editor.args).name, '远端');
    assert.equal(get(editor.args).adbIP, keep ? 'usb-test' : 'localhost');
    assert.equal(get(editor.conflict), null);
  });

test('还原数组草稿时只清理当前输入，未保存的另一项仍受保护', async () => {
  const editor = profile(() => assert.fail('还原不应写回'));
  const obsolete = editor.trackDraft('lesson_times', [1, 2]);
  const restore = editor.trackDraft('lesson_times', [1, 2]);
  editor.mark('name');
  assert.equal(await obsolete(), false);
  assert.equal(await restore(), true);
  editor.receive({ ...start, _revision: 'B', name: '新的名称' });
  assert.equal(get(editor.conflict).changed.name, '新的名称');
});

test('删除时放弃排队修改，迟到回执不能复活旧数据', async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let writes = 0;
  const editor = profile(() => {
    writes++;
    started.resolve();
    return pending.promise;
  });
  const first = editor.save('set', { name: '旧配置' });
  await started.promise;
  const second = editor.save('set', { adbIP: 'usb-test' });
  editor.dispose();
  pending.resolve(ack({ ...start, name: '旧配置', _revision: 'B' }));
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.equal(get(editor.args), null);
  assert.equal(writes, 1);
});
