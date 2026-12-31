import assert from 'node:assert/strict';
import test from 'node:test';
import { combinedLogs, mergeLogs } from '../src/features/logs/entries.ts';

test('重连按记录编号去重，同一时刻的相同内容可来自不同任务', () => {
  const a = { id: 'a', m: '开始', l: 1, t: 10 };
  const b = { ...a, id: 'b' };
  assert.deepEqual(mergeLogs([a], [a, b]), [a, b]);
});
test('时钟回拨时保留来源顺序，截取最新的五百条记录', () => {
  const logs = Array.from({ length: 500 }, (_, i) => ({ id: String(i), t: i, m: String(i), l: 1 }));
  const recovery = [
    { t: 498, m: '中断', l: 2 },
    { t: 490, m: '恢复', l: 1 },
  ];
  assert.deepEqual(combinedLogs(logs, recovery), [...logs.slice(2, 499), ...recovery, logs[499]]);
});
