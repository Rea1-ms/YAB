import test from 'node:test';
import assert from 'node:assert/strict';
import { batchChanges, confirmSchedule, eventChanges, forgetScheduleDraft, scheduleDraft } from '../src/features/scheduler/drafts.ts';

const base = { func_name: 'restart', _revision: 'a', enabled: true, daily_reset: [[6, 0, 0]], pre_task: [], next_tick: 100 };

test('调度保存只重试未生效的修改，保留运行时间及另一个窗口改过的字段', () => {
  const latest = { ...base, next_tick: 200, daily_reset: [[7, 0, 0]], _revision: 'b' };
  const mine = { daily_reset: base.daily_reset, pre_task: ['arena'] };
  assert.deepEqual(eventChanges(base, latest, mine), { patch: { pre_task: ['arena'] }, rows: [] });
  assert.deepEqual(eventChanges(base, latest, { daily_reset: [[7, 0, 0]] }), { patch: {}, rows: [] });
  const changed = [[9, 0, 0]];
  assert.deepEqual(eventChanges(base, latest, { daily_reset: changed }), {
    patch: { daily_reset: changed },
    rows: [{ key: 'daily_reset', base: base.daily_reset, latest: latest.daily_reset, mine: changed }],
  });
});

test('批量操作检测运行时间、开关和成员变化，顺序变化可自动合并', () => {
  const other = { ...base, func_name: 'arena' };
  const before = [base, other];
  const after = [other, { ...base, next_tick: 200, enabled: false }];
  assert.deepEqual(batchChanges(before, after, 'disable', '刷新'), { rows: [], canKeep: true });
  assert.deepEqual(batchChanges(before, after, 'refresh', '刷新').rows,
    [{ key: 'restart.next_tick', base: 100, latest: 200, mine: '刷新' }]);
  assert.deepEqual(batchChanges(before, after, 'enable', '刷新').rows,
    [{ key: 'restart.enabled', base: true, latest: false, mine: true }]);
  assert.equal(batchChanges(before, [other], 'refresh', '刷新').canKeep, false);
  assert.equal(batchChanges([other], before, 'disable', '刷新').canKeep, false);
});

test('跨页草稿按配置隔离，删除配置取消待确认的写入', async () => {
  const create = () => ({ drafts: {}, decisions: [] });
  const local = scheduleDraft('account', create);
  local.drafts.restart = { mine: { pre_task: ['arena'] } };
  assert.equal(scheduleDraft('account', create), local);
  assert.deepEqual(scheduleDraft('second', create).drafts, {});
  const pending = confirmSchedule('account', local, [{ key: 'pre_task' }]);
  forgetScheduleDraft('account');
  assert.equal(await pending, false);
  assert.deepEqual(scheduleDraft('account', create).drafts, {});
  forgetScheduleDraft('account');
  forgetScheduleDraft('second');
});
