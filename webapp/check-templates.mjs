import { globSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parse } from 'svelte/compiler';
import { checkKey, inspectComponent } from './checks/component.mjs';
import { checkStyles } from './checks/styles.mjs';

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
    return value;
  });
}

// Each OR alternative must be covered by an earlier, possibly less restrictive, branch.
function alternatives(test) {
  return split(test, '||').map((term) => new Set(split(term, '&&').map(expressionKey)));
}

function checkBranch(branch, previous, report) {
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
  return previous.concat(current);
}

export function checkTemplate(source, filename) {
  const issues = [];
  function report(node, message) {
    const prefix = source.slice(0, node.start);
    const line = prefix.split('\n').length;
    const column = node.start - prefix.lastIndexOf('\n');
    issues.push(`${filename}:${line}:${column} ${message}`);
  }
  const tree = parse(source, { modern: true, filename });
  const branches = new WeakMap();
  inspectComponent(tree, report, (node, parent) => {
    if (node.type === 'EachBlock') checkKey(node, report);
    if (node.type === 'HtmlTag') report(node, '禁止使用 {@html} 直接渲染原始网页内容');
    if (node.type === 'RegularElement') checkStyles(node.attributes, report);
    if (node.type === 'IfBlock') {
      // Only direct children of the else fragment inherit conditions. Siblings are independent.
      const previous = branches.get(parent) ?? [];
      if (previous.length || node.alternate) {
        const seen = checkBranch(node, previous, report);
        if (node.alternate) branches.set(node.alternate, seen);
      }
    }
  });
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
