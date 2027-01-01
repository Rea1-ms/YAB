import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeFields } from '../src/shared/utils/merge.ts';
import { directoryStore } from '../src/shared/utils/directory-store.ts';
import { get } from 'svelte/store';

test('不同字段可以合并，列表整体比较，字典键顺序无关', () => {
  const base = { first: 0, list: [1, 2], data: { a: 1, b: 2 }, other: 0 };
  const latest = { ...base, first: 1, list: [1, 3], data: { b: 2, a: 1 } };
  const mine = { ...base, list: [2, 1], data: { a: 2, b: 2 }, other: 1 };
  const { patch, rows } = mergeFields(base, latest, mine);
  assert.deepEqual(patch, { list: [2, 1], data: mine.data, other: 1 });
  assert.deepEqual(rows, [{ key: 'list', base: [1, 2], latest: [1, 3], mine: [2, 1] }]);
  assert.deepEqual(mergeFields(base, latest, latest), { patch: {}, rows: [] });
});
test('配置删除后即使同名重建也不接收旧回执，其他配置不受影响', () => {
  const state = directoryStore(() => []);
  const a = state.get('a');
  state.get('b').set([1]);
  state.release('a');
  const current = state.get('a');
  a.set([2]);
  assert.deepEqual(get(current), []);
  assert.deepEqual(get(state.get('b')), [1]);
  state.reset(() => []);
  assert.deepEqual(get(state.get('b')), []);
});
