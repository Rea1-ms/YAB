type Fields = Record<string, unknown>;
export interface ConflictRow {
  key: string;
  base: unknown;
  latest: unknown;
  mine: unknown;
}

// JSON 配置中对象键顺序无意义，列表顺序有意义。
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal((a as Fields)[key], (b as Fields)[key]))
  );
}

export function mergeFields(base: Fields, latest: Fields, mine: Fields) {
  const patch: Fields = {};
  const rows: ConflictRow[] = [];
  for (const [key, value] of Object.entries(mine)) {
    if (key === '_revision' || equal(value, base[key]) || equal(value, latest[key])) continue;
    Object.defineProperty(patch, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    if (!equal(base[key], latest[key]))
      rows.push({ key, base: base[key], latest: latest[key], mine: value });
  }
  return { patch, rows };
}
