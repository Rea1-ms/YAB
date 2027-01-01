import { parse } from 'css-tree';
import properties from 'mdn-data/css/properties.json' with { type: 'json' };

// MDN lists the constituent longhands as the initial value of a shorthand.
function covers(name, earlier) {
  const parts = properties[name]?.initial;
  return Array.isArray(parts) && parts.some((part) => part === earlier || covers(part, earlier));
}

export function checkStyles(attributes, report) {
  const seen = new Set();
  function add(raw, node) {
    const custom = raw.startsWith('--');
    const name = custom ? raw : raw.toLowerCase();
    if (!custom && !name.startsWith('-') && !Object.hasOwn(properties, name)) {
      report(node, `未知样式属性 ${name}`);
    }
    if (seen.has(name)) report(node, `重复样式属性 ${name}`);
    for (const previous of seen) {
      if (covers(name, previous)) report(node, `简写 ${name} 会覆盖前面的 ${previous}`);
    }
    seen.add(name);
  }
  // Svelte applies style directives after the inline style regardless of source order.
  for (const attr of attributes) {
    if (attr.type !== 'Attribute' || attr.name !== 'style') continue;
    const value = attr.value;
    // Preserve declaration boundaries inside strings, functions and comments. A dynamic
    // value is opaque and a dynamic property name cannot be validated statically.
    const css = Array.isArray(value)
      ? value.map((part) => (part.type === 'Text' ? part.data : 'var(--value)')).join('')
      : value.expression?.type === 'Literal'
        ? value.expression.value
        : null;
    if (typeof css !== 'string') continue;
    const declarations = parse(css, { context: 'declarationList', parseValue: false });
    declarations.children.forEach((decl) => {
      if (decl.type === 'Declaration') add(decl.property, attr);
    });
  }
  for (const attr of attributes) {
    if (attr.type === 'StyleDirective') add(attr.name, attr);
  }
}
