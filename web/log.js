// One JSON object per line. Values that can hold a credential or what a user typed are
// replaced before the line is written.

const REDACTED = '[redacted]';
const EXACT = new Set(['authorization', 'cookie', 'set-cookie', 'text', 'content', 'input', 'password', 'token']);
const MAX_DEPTH = 8;

function sensitive(key) {
  const name = key.toLowerCase();
  return EXACT.has(name) || name.endsWith('token') || name.endsWith('password') || name.endsWith('cookie');
}

function clean(value, depth, seen) {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    const out = { name: value.name, message: value.message };
    if (value.code !== undefined) out.code = value.code;
    if (value.status !== undefined) out.status = value.status;
    return out;
  }
  if (seen.has(value) || depth >= MAX_DEPTH) return '[omitted]';
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.map((item) => clean(item, depth + 1, seen));
  } else {
    out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = sensitive(key) ? REDACTED : clean(item, depth + 1, seen);
    }
  }
  seen.delete(value);
  return out;
}

export function createLog(stream = process.stdout) {
  const write = (level) => (event, fields = {}) => {
    const entry = { ...clean(fields, 0, new Set()), time: new Date().toISOString(), level, event };
    stream.write(`${JSON.stringify(entry)}\n`);
  };
  return { info: write('info'), warn: write('warn'), error: write('error') };
}
