import test from 'node:test';
import assert from 'node:assert/strict';
import { get, writable } from 'svelte/store';
import { makeDraft, setEnabled } from '../src/lib/features/scheduler/events.ts';

for (const firstFails of [true, false]) {
  test('并发切换两行，失败回执' + (firstFails ? '先到' : '后到'), async () => {
    const a = { func_name: 'arena', enabled: false };
    const b = { func_name: 'cafe_reward', enabled: false };
    const events = writable([a, b]);
    const fail = Promise.withResolvers();
    const success = Promise.withResolvers();
    const one = setEnabled(events, a, true, () => fail.promise);
    const two = setEnabled(events, b, true, () => success.promise);
    assert.deepEqual(
      get(events).map((e) => e.enabled),
      [true, true],
    );
    if (firstFails) {
      fail.resolve(undefined);
      await one;
      success.resolve(null);
    } else {
      success.resolve(null);
      await two;
      fail.resolve(undefined);
    }
    await Promise.all([one, two]);
    assert.deepEqual(get(events), [a, { ...b, enabled: true }]);
  });
}

test('迟到的失败不能覆盖服务端推送', async () => {
  const item = { enabled: false, next_tick: 0 };
  const events = writable([item]);
  const reply = Promise.withResolvers();
  const operation = setEnabled(events, item, true, () => reply.promise);
  events.set([{ enabled: true, next_tick: 100 }]);
  reply.resolve(undefined);
  await operation;
  assert.deepEqual(get(events), [{ enabled: true, next_tick: 100 }]);
});

test('编辑重置时间、禁用时段与前置任务不会改写原数据或已提交的值', () => {
  const original = {
    daily_reset: [[8, 0, 0]],
    disabled_time_range: [
      [
        [1, 0, 0],
        [3, 0, 0],
      ],
    ],
    pre_task: ['arena'],
    post_task: [],
  };
  const draft = makeDraft(original);
  draft.daily_reset[0][0] = 10;
  draft.disabled_time_range[0][1][0] = 4;
  draft.pre_task.pop();
  const saved = makeDraft(draft);
  draft.daily_reset[0][0] = 12;
  assert.equal(saved.daily_reset[0][0], 10);
  assert.equal(original.daily_reset[0][0], 8);
  assert.equal(original.disabled_time_range[0][1][0], 3);
  assert.deepEqual(original.pre_task, ['arena']);
});
