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
    const remote = { ...start, name: '远端', adbIP: 'remote', _revision: 'B' };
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
    assert.deepEqual(get(editor.conflict).rows, [{ key:'adbIP', base:'localhost', latest:'remote', mine:'usb-test' }]);
    editor.resolve(keep);
    await done.promise;
    stop();
    assert.deepEqual(submitted, keep ? ['B'] : []);
    assert.equal(get(editor.args).name, '远端');
    assert.equal(get(editor.args).adbIP, keep ? 'usb-test' : 'remote');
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
  assert.equal(get(editor.conflict).rows[0].latest, '新的名称');
  assert.equal(get(editor.conflict).canKeep, false);
});

test('未提交输入只锁定自己的字段，相同扫荡无需重置进度', async () => {
  const editor = profile(() => assert.fail('不应重复扫荡'));
  editor.mark('hardPriority');
  editor.receive({...start, _revision:'B', name:'外部', hardPriority:'29-1-3', unfinished_hard_tasks:[]});
  assert.equal(get(editor.args).name, '外部');
  assert.equal(await editor.save('set_sweep',{hardPriority:'29-1-3'}), true);
  assert.deepEqual(get(editor.args).unfinished_hard_tasks, []);
  assert.equal(get(editor.conflict), null);
});

test('分组冲突回执后仅重放用户改过且未生效的字段', async () => {
  const remote = {...start, _revision:'B', name:'外部', lesson_times:[3]};
  const calls = [];
  const editor = profile(async (dir, method, params, revision) => {
    calls.push([method,params.values,revision]);
    return revision === 'A' ? {type:'conflict', snapshot:remote} : ack({...remote,...params.values,_revision:'C'});
  });
  assert.equal(await editor.save('set_fields',{name:start.name, lesson_times:[3], adbIP:'usb'}),true);
  assert.deepEqual(calls,[['set_fields',{lesson_times:[3],adbIP:'usb'},'A'],['set_fields',{adbIP:'usb'},'B']]);
  assert.equal(get(editor.args).name,'外部');
});

test('同名对话框保留打开时的原名，确认后再次变更仍需重审', async () => {
  const editor = profile(async (dir,method,params,revision) => {
    assert.equal(revision,'B');
    return {type:'conflict',snapshot:{...start,name:'第三个',_revision:'C'}};
  });
  const dialog = editor.beginRename(start.name);
  editor.receive({...start,name:'第二个',_revision:'B'});
  assert.equal(await dialog.save('我的'), false);
  assert.equal(await editor.resolve(true),false);
  assert.deepEqual(get(editor.conflict).rows,[{key:'name',base:'第二个',latest:'第三个',mine:'我的'}]);
  assert.equal(await editor.beginRename('第三个').save('第三个'),true);
  assert.equal(get(editor.args).name,'第三个');
});

test('先到的推送保留其他窗口修改，后输入的同名值基于自己的回执', async () => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const sent = [];
  const first = {...start, name:'first', _revision:'B'};
  const peer = {...first, adbIP:'usb', _revision:'C'};
  const editor = profile(async (dir,method,params,revision) => {
    sent.push([revision,params.value]);
    if (revision === 'A') {
      started.resolve();
      return pending.promise;
    }
    return ack({...peer,name:params.value,_revision:'D'});
  });
  editor.mark('name');
  const saved = editor.save('set',{name:'first'});
  await started.promise;
  editor.mark('name');
  const restore = editor.save('set',{name:start.name});
  editor.receive(peer);
  pending.resolve(ack(first));
  assert.deepEqual(await Promise.all([saved,restore]),[true,true]);
  assert.deepEqual(sent,[['A','first'],['C',start.name]]);
  assert.equal(get(editor.args).adbIP,'usb');
});

test('同字段未提交输入能取消，其他字段仍可独立提交', async () => {
  const peer = {...start,lesson_times:[5],_revision:'B'};
  const editor = profile(async (dir,method,params,revision) => {
    assert.equal(revision,'B');
    return ack({...peer,name:params.value,_revision:'C'});
  });
  const cancel = editor.trackDraft('lesson_times',start.lesson_times);
  editor.receive(peer);
  assert.equal(await editor.save('set',{name:'独立'}),true);
  assert.equal(get(editor.conflict).canKeep,false);
  assert.deepEqual(get(editor.args).lesson_times,start.lesson_times);
  assert.equal(await cancel(),true);
  assert.deepEqual(get(editor.args).lesson_times,[5]);
  assert.equal(get(editor.conflict),null);
});

test('扫荡冲突回执中目标已生效，不重复执行副作用',async () => {
  let writes = 0;
  const editor = profile(async () => {
    writes++;
    return {type:'conflict',snapshot:{...start,_revision:'B',hardPriority:'29-1-3',unfinished_hard_tasks:[]}};
  });
  assert.equal(await editor.save('set_sweep',{hardPriority:'29-1-3'}),true);
  assert.equal(writes,1);
  assert.deepEqual(get(editor.args).unfinished_hard_tasks,[]);
});

test('保存失败保留原文，旧回执不清除后来输入，放弃时清空',async () => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const editor = profile(async (dir,method,params) => {
    if (params.value === 'invalid') return undefined;
    started.resolve();
    return pending.promise;
  });
  editor.trackDraft('name','invalid',' invalid ');
  assert.equal(await editor.save('set',{name:'invalid'}),false);
  assert.equal(editor.getDraftText('name'),' invalid ');
  editor.trackDraft('name','valid',' valid ');
  const saved = editor.save('set',{name:'valid'});
  await started.promise;
  editor.trackDraft('name','', '');
  pending.resolve(ack({...start,name:'valid',_revision:'B'}));
  await saved;
  assert.equal(editor.getDraftText('name'),'');
  editor.receive({...start,name:'peer',_revision:'C'});
  editor.resolve(false);
  assert.equal(editor.getDraftText('name'),undefined);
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
