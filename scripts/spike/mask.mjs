// Replaces environment identifiers in recorded frames with stable placeholders, so the fixtures
// can be committed. The same original value always maps to the same placeholder, which keeps
// references between events (tool_use_id, stop_reason.event_ids) intact.

const ID = /\b([a-z]{3,12})_01[A-Za-z0-9]{16,}\b/g;

export function createMasker({ literals = {} } = {}) {
  const seen = new Map();
  const counters = new Map();

  function maskString(text) {
    let out = text;
    // values known from the environment (bucket name, gateway and runtime IDs, role names)
    for (const [value, placeholder] of Object.entries(literals)) {
      if (value) out = out.split(value).join(placeholder);
    }
    // service IDs: sesn_01..., agent_01..., sevt_01..., and whatever else follows the pattern
    out = out.replace(ID, (whole, prefix) => {
      if (!seen.has(whole)) {
        const next = (counters.get(prefix) ?? 0) + 1;
        counters.set(prefix, next);
        seen.set(whole, `${prefix}_${String(next).padStart(3, '0')}`);
      }
      return seen.get(whole);
    });
    // IAM unique IDs and the name of the caller's role (events carry both in sent_by)
    out = out.replace(/\b(AROA|AIDA|AKIA|ASIA)[A-Z0-9]{16,}\b/g, '$1EXAMPLEID');
    out = out.replace(/(arn:aws[a-z-]*:(?:iam|sts)::[0-9]{12}:(?:role|assumed-role|user)\/)(?!cma-desk-)[^"\s]+/g, '$1<caller>');
    // any account ID left, inside an ARN or alone
    out = out.replace(/(^|[^0-9])[0-9]{12}(?=[^0-9]|$)/g, '$1111122223333');
    return out;
  }

  function mask(value) {
    if (typeof value === 'string') return maskString(value);
    if (Array.isArray(value)) return value.map(mask);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item)]));
    }
    return value;
  }

  return mask;
}
