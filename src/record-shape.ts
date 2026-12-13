export function exactKeys(value: unknown, keys: readonly string[]): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// IndexedDB preserves enumerable own fields attached to arrays, while JSON
// silently discards them. Require index-only dense arrays for lossless export
// or for replacing the current snapshot with either supported format.
export function indexedArrayOnly(rows: readonly unknown[]): boolean {
  if (!Array.isArray(rows)) return false;
  const keys = Object.keys(rows);
  return rows.length === keys.length && keys.every((key, index) => key === String(index));
}
