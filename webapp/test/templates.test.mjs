import assert from 'node:assert/strict';
import test from 'node:test';
import { checkTemplate } from '../check-templates.mjs';

const check = (source) => checkTemplate(source, 'Page.svelte');

function rejects(source, expected) {
  assert.match(check(source).join('\n'), expected, source);
}

test('列表键必须使用本层循环变量，属性名和回调形参不算引用', () => {
  for (const key of ['1', 'outer', 'outer + 1', 'other.row', 'items.map(row => row.id)']) {
    rejects(`{#each rows as row (${key})}{row}{/each}`, /列表键必须引用/);
  }
  assert.deepEqual(check('{#each rows as {id: code}, i (`${code}-${i}`)}{code}{/each}'), []);
  assert.deepEqual(check('{#each rows as row, i (i)}{row}{/each}'), []);
  assert.deepEqual(check('{#each rows as row (keyOf(row))}{row}{/each}'), []);
});

test('检查直接嵌入否则分支的重复条件，保留参与取值运算的左右顺序', () => {
  rejects('{#if a}x{:else}{#if a}y{/if}{/if}', /重复条件/);
  for (const op of ['||', '&&']) {
    assert.deepEqual(check(`{#if (a ${op} b) === 2}x{:else if (b ${op} a) === 2}y{/if}`), []);
  }
  assert.deepEqual(check('{#if a}x{:else}{#if b}1{/if}{#if b}2{/if}{/if}'), []);
});

test('绑定元素的写入和结构变更要报告，读取、焦点、局部同名变量不误报', () => {
  const bound = (code) =>
    `<script lang="ts">let el: HTMLDivElement;${code}</script><div bind:this={el}></div>`;
  rejects(bound('function paint(){el.innerHTML="x"}'), /直接写入/);
  rejects(bound('function clear(){el?.replaceChildren()}'), /直接修改/);
  rejects(bound('function clear(){el["textContent"]=""}'), /直接写入/);
  assert.deepEqual(
    check(
      bound(
        'function paint(el: HTMLElement){el.remove()} function focus(){el.focus();return el.innerText}',
      ),
    ),
    [],
  );
  assert.deepEqual(
    check('<script>let el;function run(){el.remove()}</script><Child bind:this={el}/>'),
    [],
  );
});

test('识别状态别名和异步回调，允许读取值、订阅与传递给子组件', () => {
  const component = (code, body = '') =>
    `<script>import { writable as make, derived, get } from 'svelte/store';const count=make(1);${code}</script>${body}`;
  rejects(component('', '<p>{count}</p>'), /读取状态值/);
  rejects(component('', '{#if count}x{/if}'), /读取状态值/);
  rejects(component('const total=count+1;'), /读取状态值/);
  rejects(component('const label = `数量 ${count}`;'), /读取状态值/);
  rejects(component('', '{#if enabled && count}x{/if}'), /读取状态值/);
  assert.deepEqual(
    check(component('const store = $derived(profile?.args ?? count);', '{$store}')),
    [],
  );
  rejects(component('const twice=derived(count,async n=>n*2);'), /异步函数/);
  rejects(component('async function load(){} make(2,load);'), /异步函数/);
  rejects(
    `<script>import * as st from 'svelte/store'; st.readable(1, async () => {});</script>`,
    /异步函数/,
  );
  assert.deepEqual(
    check(
      component(
        'const value = get(count); count.subscribe(console.log);',
        '<Child {count}/>{$count}{#each rows as count (count.id)}{count}{/each}',
      ),
    ),
    [],
  );
  assert.deepEqual(check(component('function local(make){make(1,async()=>{})}')), []);
});

test('按声明检查样式，保留自定义属性、动态值、合法简写顺序和字符串中的分号', () => {
  rejects('<div style:backgrond={color}></div>', /未知样式属性/);
  rejects('<div style="color:red;COLOR:blue"></div>', /重复样式属性/);
  rejects('<div style="margin-left:{size}px; margin:0"></div>', /简写 margin/);
  rejects('<div style="border-left-width:1px" style:border={value}></div>', /简写 border/);
  assert.deepEqual(
    check(
      `<div style="content: 'a;color:red';color:blue;margin:0;margin-right:1px" style:--foo={x}></div>`,
    ),
    [],
  );
  assert.deepEqual(
    check('<div style="--Theme:1;--theme:2;-webkit-mask:none" style:anchor-name={x}></div>'),
    [],
  );
});

test('对象和函数不能直接显示为文本，但可以作为组件参数', () => {
  for (const value of ['{name: 1}', '[1,2]', '() => 1', 'function () {}']) {
    rejects(`<p>{${value}}</p>`, /直接插入文本/);
    assert.deepEqual(check(`<Widget value={${value}}/>`), []);
  }
});

test('事件拒绝非函数常量，允许可选回调与同名的循环处理器', () => {
  rejects('<button onclick={42}>x</button>', /事件处理器/);
  rejects(
    '<script>const fn=false; const handler=fn;</script><button onclick={handler}>x</button>',
    /事件处理器/,
  );
  assert.deepEqual(check('<button onclick={null} onfocus={()=>1}>ok</button>'), []);
  assert.deepEqual(
    check(
      '<script>const fn=1;</script>{#each handlers as fn (fn)}<button onclick={fn}>go</button>{/each}',
    ),
    [],
  );
});

test('禁止静态、动态导入或转出框架内部接口，允许公开接口和名称相似的包', () => {
  for (const statement of [
    "import 'svelte/internal'",
    "import('svelte/internal/client')",
    "export * from 'svelte/internal/server'",
  ]) {
    rejects(`<script module>${statement}</script>`, /框架内部接口/);
  }
  assert.deepEqual(
    check(`<script>import 'svelte/store';import 'svelte/internal-tools';</script>`),
    [],
  );
});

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
