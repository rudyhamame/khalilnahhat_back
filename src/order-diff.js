// The data atoms a saved modification changed: [{path, from, to}] between the order before and after it.
const leaves = (value, prefix = '', out = {}) => {
  if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
    const plain = typeof value.toObject === 'function' ? value.toObject() : value;
    for (const key of Object.keys(plain)) leaves(plain[key], prefix ? `${prefix}.${key}` : key, out);
  } else out[prefix] = value;
  return out;
};
const IGNORED = /^(planning|_id|__v|event\.timezone|event\.venue\.(latitude|longitude|source|sourceId|sourceAttribution))/;
function orderChanges(before, after) {
  if (!before || !after) return [];
  const a = leaves(before), b = leaves(after), paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return paths.filter(path => !IGNORED.test(path) && JSON.stringify(a[path] ?? null) !== JSON.stringify(b[path] ?? null))
    .map(path => ({ path, from: a[path] ?? null, to: b[path] ?? null }));
}
module.exports = { orderChanges };
