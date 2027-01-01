import { globSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parse } from 'svelte/compiler';

function split(node, operator) {
  return node.type === 'LogicalExpression' && node.operator === operator
    ? [...split(node.left, operator), ...split(node.right, operator)]
    : [node];
}

// Compare expression structure without source positions or comments. Keep literal spelling
// so distinct regular expressions and large integer constants remain distinguishable.
const metadata = new Set(['start', 'end', 'loc', 'range', 'leadingComments', 'trailingComments']);
function expressionKey(node) {
  return JSON.stringify(node, (key, value) => {
    if (metadata.has(key)) return undefined;
    if (typeof value === 'bigint') return String(value);
    if (value?.type === 'LogicalExpression' && ['&&', '||'].includes(value.operator)) {
      return [value.operator, split(value, value.operator).map(expressionKey).sort()];
    }
    return value;
  });
}

// Each OR alternative must be covered by an earlier, possibly less restrictive, branch.
function alternatives(test) {
  return split(test, '||').map((term) => new Set(split(term, '&&').map(expressionKey)));
}

function checkChain(branch, report) {
  const previous = [];
  while (branch) {
    const current = alternatives(branch.test);
    const covered = (terms) =>
      terms.every((term) => previous.some((prior) => prior.isSubsetOf(term)));
    const factors = split(branch.test, '&&');
    if (
      covered(current) ||
      (factors.length > 1 && factors.some((part) => covered(alternatives(part))))
    ) {
      report(branch.test, '重复条件，前面的分支已覆盖此条件');
    }
    previous.push(...current);
    const next = branch.alternate?.nodes[0];
    branch = next?.elseif ? next : null;
  }
}

export function checkTemplate(source, filename) {
  const issues = [];
  function report(node, message) {
    const prefix = source.slice(0, node.start);
    const line = prefix.split('\n').length;
    const column = node.start - prefix.lastIndexOf('\n');
    issues.push(`${filename}:${line}:${column} ${message}`);
  }
  function visit(node) {
    if (node.type === 'EachBlock' && node.context && !node.key) {
      report(node, '列表缺少唯一标识，请在循环中指定键');
    } else if (node.type === 'HtmlTag') {
      report(node, '禁止使用 {@html} 直接渲染原始网页内容');
    } else if (node.type === 'IfBlock' && !node.elseif && node.alternate) {
      checkChain(node, report);
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) visit(item);
      } else if (child?.type) visit(child);
    }
  }
  visit(parse(source, { modern: true, filename }).fragment);
  return issues;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const file of globSync('src/**/*.svelte')) {
    for (const issue of checkTemplate(readFileSync(file, 'utf8'), file)) {
      console.error(issue);
      process.exitCode = 1;
    }
  }
}
