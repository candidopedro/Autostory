// B6: logs só com campos permitidos. Nunca bytes, base64, legendas, respostas completas ou segredos.
const ALLOWED = new Set([
  'event', 'reqId', 'sha256', 'model', 'modelVersion', 'latencyMs', 'finishReason', 'blockReason', 'checks',
  'similarity', 'outcome', 'source', 'attempts', 'style', 'level', 'used', 'cap', 'reason',
]);
const TOKEN = /^[\w.:-]{1,80}$/;

function clean(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return TOKEN.test(value) ? value : undefined; // texto livre não entra
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (/^\w{1,40}$/.test(k) && typeof v === 'boolean') out[k] = v;
    return out;
  }
  return undefined;
}

function createLogger(write = (line) => console.log(line)) {
  return (fields) => {
    const out = { ts: new Date().toISOString() };
    for (const [k, v] of Object.entries(fields || {})) {
      if (!ALLOWED.has(k)) continue;
      const c = clean(v);
      if (c !== undefined) out[k] = c;
    }
    write('[storycraft] ' + JSON.stringify(out));
  };
}

module.exports = { createLogger };
