import assert from 'node:assert/strict';
import test from 'node:test';
import { checkTemplate } from '../check-templates.mjs';

const check = (source) => checkTemplate(source, 'Page.svelte');

test('嵌套列表和原始网页内容分别报告源文件位置', () => {
  const issues = check(
    `<section>\n  {#each rows as { id }, i}\n    {@html id}\n  {/each}\n</section>`,
  );
  assert.equal(issues.length, 2);
  assert.match(issues[0], /Page.svelte:2:3 列表缺少唯一标识/);
  assert.match(issues[1], /Page.svelte:3:5 禁止使用/);
});

test('允许带键的列表、无循环变量的重复块和普通文本插值', () => {
  assert.deepEqual(
    check(`{#each rows as row (row.id)}{row.html}{/each}{#each Array(3)}x{/each}`),
    [],
  );
  assert.deepEqual(
    check(`<script lang="ts">const sample = '{@html x}';</script><!-- {@html x} -->`),
    [],
  );
});

test('同一条件链忽略空白和位置，并识别前面多个分支共同覆盖的条件', () => {
  for (const source of [
    '{#if user.id === 1}a{:else if other}b{:else if user.id===1}c{/if}',
    '{#if a && b}a{:else if b && a}b{/if}',
    '{#if a}a{:else if b && a}b{/if}',
    '{#if a}a{:else if b}b{:else if a || b}c{/if}',
    '{#if a || b}a{:else if (b || a) && c}b{/if}',
  ]) {
    assert.match(check(source).join('\n'), /重复条件/, source);
  }
});

test('部分重合、独立条件和不同字面量不误报', () => {
  assert.deepEqual(check('{#if a}a{:else if a || b}b{/if}{#if a}c{/if}'), []);
  assert.deepEqual(check('{#if a && b}x{:else if a}y{/if}'), []);
  assert.deepEqual(check('{#if id === 1n}x{:else if id === 2n}y{/if}'), []);
});
