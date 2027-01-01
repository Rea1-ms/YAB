import { analyze, extract_names, Scope } from 'periscopic';

const mutators = new Set([
  'appendChild',
  'insertBefore',
  'normalize',
  'removeChild',
  'replaceChild',
  'after',
  'append',
  'before',
  'insertAdjacentElement',
  'insertAdjacentHTML',
  'insertAdjacentText',
  'prepend',
  'remove',
  'replaceChildren',
  'replaceWith',
]);
const content = new Set(['textContent', 'innerHTML', 'outerHTML', 'innerText', 'outerText']);
const factories = new Set(['writable', 'readable', 'derived']);
const textObjects = new Set([
  'ObjectExpression',
  'ArrayExpression',
  'ClassExpression',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

function unwrap(node) {
  while (
    node &&
    ['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ChainExpression'].includes(
      node.type,
    )
  ) {
    node = node.expression;
  }
  return node;
}

function memberName(node) {
  return node.computed ? node.property.value : node.property.name;
}

function eachNames(node) {
  const names = node.context ? extract_names(node.context) : [];
  if (node.index) names.push(node.index);
  return names;
}

export function checkKey(node, report) {
  if (!node.context) return;
  if (!node.key) {
    report(node, '列表缺少唯一标识，请在循环中指定键');
    return;
  }
  const key = node.key;
  const references = key.type === 'Identifier' ? new Set([key.name]) : analyze(key).globals;
  if (!eachNames(node).some((name) => references.has(name))) {
    report(key, '列表键必须引用当前循环的元素或索引');
  }
}

// The JS scope analyser knows function and block scopes but not Svelte's template bindings.
function childScope(parent, child, scope) {
  let names;
  if (parent.type === 'EachBlock' && child === parent.body) names = eachNames(parent);
  if (parent.type === 'SnippetBlock' && child === parent.body)
    names = parent.parameters.flatMap(extract_names);
  if (parent.type === 'AwaitBlock') {
    if (child === parent.then && parent.value) names = extract_names(parent.value);
    if (child === parent.catch && parent.error) names = extract_names(parent.error);
  }
  if (!names) return scope;
  const inner = new Scope(scope, true);
  for (const name of names) inner.declarations.set(name, parent);
  return inner;
}

function walk(node, scope, map, visit, parent) {
  const local = map.get(node);
  if (local) {
    local.parent = scope;
    scope = local;
  }
  visit(node, parent, scope);
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) walk(item, scope, map, visit, node);
    } else if (child?.type) {
      walk(child, childScope(node, child, scope), map, visit, node);
    }
  }
}

function binding(scope, id) {
  if (id?.type !== 'Identifier') return;
  const decl = scope.find_owner(id.name)?.declarations.get(id.name);
  if (decl?.type === 'VariableDeclaration')
    return decl.declarations.find((d) => d.id.name === id.name);
  return decl;
}

function scriptScope(program, outer) {
  const { scope, map } = analyze(program);
  scope.parent = outer;
  return { program, scope, map };
}

export function inspectComponent(tree, report, visitTemplate) {
  const scripts = [];
  for (const script of [tree.module, tree.instance]) {
    if (script) scripts.push(scriptScope(script.content, scripts.at(-1)?.scope));
  }
  const template = scriptScope(tree.fragment, scripts.at(-1)?.scope);
  const imports = new Map();
  const elements = new Set();
  const stores = new Set();
  const constants = new Map();
  const asyncFunctions = new Set();

  function root(expr, scope) {
    let node = unwrap(expr);
    if (node?.type !== 'Identifier') return node;
    const visited = new Set();
    while (node?.type === 'Identifier' && !visited.has(node)) {
      visited.add(node);
      const owner = scope.find_owner(node.name);
      const init = constants.get(binding(scope, node));
      if (!init) break;
      scope = owner;
      node = unwrap(init);
    }
    return node;
  }

  function factory(expr, scope) {
    const callee = unwrap(expr);
    if (callee.type === 'MemberExpression') {
      return (
        imports.get(binding(scope, callee.object)) === '*' && factories.has(memberName(callee))
      );
    }
    return factories.has(imports.get(binding(scope, callee)));
  }

  for (const { program, scope } of scripts) {
    for (const node of program.body) {
      if (node.type !== 'ImportDeclaration' || node.source.value !== 'svelte/store') continue;
      for (const item of node.specifiers) {
        if (item.type === 'ImportNamespaceSpecifier') {
          scope.declarations.set(item.local.name, item);
          imports.set(item, '*');
        } else if (item.imported) imports.set(item, item.imported.name);
      }
    }
  }

  function collect(node, parent, scope) {
    if (
      node.type === 'VariableDeclarator' &&
      node.init?.type === 'CallExpression' &&
      factory(node.init.callee, scope)
    )
      stores.add(node);
    if (node.type === 'FunctionDeclaration' && node.async) asyncFunctions.add(node);
    if (node.type === 'VariableDeclarator' && node.init && parent.kind === 'const') {
      constants.set(node, node.init);
    }
    if (node.type === 'BindDirective' && node.name === 'this' && parent.type === 'RegularElement') {
      const variable = binding(scope, node.expression);
      if (variable) elements.add(variable);
    }
  }

  function check(node, parent, scope) {
    function read(expr) {
      const id = unwrap(expr);
      if (id?.type === 'LogicalExpression') return read(id.right);
      if (id?.type === 'ConditionalExpression') {
        read(id.consequent);
        read(id.alternate);
        return;
      }
      if (stores.size && stores.has(binding(scope, id)))
        report(id, `请使用 $${id.name} 或 get(${id.name}) 读取状态值`);
    }
    const source = node.source?.value;
    if (
      [
        'ImportDeclaration',
        'ImportExpression',
        'ExportNamedDeclaration',
        'ExportAllDeclaration',
      ].includes(node.type) &&
      typeof source === 'string' &&
      /^svelte\/internal(?:\/|$)/.test(source)
    ) {
      report(node.source, '禁止使用 Svelte 框架内部接口');
    }
    if (node.type === 'CallExpression') {
      const target = unwrap(node.callee);
      if (
        target.type === 'MemberExpression' &&
        mutators.has(memberName(target)) &&
        elements.has(binding(scope, unwrap(target.object)))
      ) {
        report(target, '不要直接修改绑定元素的内容或子节点');
      }
      if (imports.size && factory(target, scope)) {
        const callback = node.arguments[1];
        const resolved = root(callback, scope);
        if (
          (['ArrowFunctionExpression', 'FunctionExpression'].includes(resolved?.type) &&
            resolved.async) ||
          asyncFunctions.has(binding(scope, callback))
        ) {
          report(callback, '状态初始化或派生回调不能是异步函数');
        }
      }
    }
    if (node.type === 'AssignmentExpression') {
      const target = unwrap(node.left);
      if (
        target.type === 'MemberExpression' &&
        content.has(memberName(target)) &&
        elements.has(binding(scope, unwrap(target.object)))
      ) {
        report(target, '不要直接写入绑定元素的内容');
      }
    }
    if (node.type === 'BinaryExpression') {
      read(node.left);
      read(node.right);
    }
    // Only the left side of && and || is coerced to boolean. A fallback such as
    // profile?.args ?? empty intentionally selects a store, not its current value.
    if (node.type === 'LogicalExpression' && node.operator !== '??') read(node.left);
    if (node.type === 'TemplateLiteral') node.expressions.forEach(read);
    if (node.type === 'AwaitExpression') read(node.argument);
    if (node.type === 'MemberExpression' && node.computed) read(node.property);
    if (['IfBlock', 'IfStatement', 'ConditionalExpression', 'WhileStatement'].includes(node.type))
      read(node.test);
    if (['EachBlock', 'AwaitBlock', 'ClassDirective'].includes(node.type)) read(node.expression);
    if (node.type === 'UnaryExpression' && node.operator !== 'typeof') read(node.argument);
    if (node.type === 'ExpressionTag') {
      if (parent.type === 'Fragment' || (parent.type === 'Attribute' && parent.value.length > 1)) {
        read(node.expression);
        if (textObjects.has(unwrap(node.expression).type))
          report(node, '不能将对象、数组或函数直接插入文本');
      }
    }
    if (node.type === 'RegularElement') {
      for (const attr of node.attributes) {
        if (attr.type === 'Attribute') read(attr.value.expression);
        const expr =
          attr.type === 'OnDirective'
            ? attr.expression
            : attr.type === 'Attribute' && /^on[a-z]/.test(attr.name)
              ? attr.value.expression
              : null;
        if (!expr) continue;
        const handler = root(expr, scope);
        if (
          handler.type === 'Literal'
            ? handler.value !== null
            : [
                'ArrayExpression',
                'ObjectExpression',
                'ClassExpression',
                'TemplateLiteral',
              ].includes(handler.type)
        ) {
          report(expr, '事件处理器必须是函数');
        }
      }
    }
  }

  const all = [...scripts, template];
  for (const { program, scope, map } of all) walk(program, scope, map, collect);
  for (const unit of all) {
    walk(unit.program, unit.scope, unit.map, (node, parent, scope) => {
      check(node, parent, scope);
      if (unit === template) visitTemplate(node, parent);
    });
  }
}
