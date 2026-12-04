// Rota HTTP /api/story com a API Gemini mockada: mensagens de erro sem detalhes internos (B8) e sem chave (B6).
const test = require('node:test');
const assert = require('node:assert/strict');
const { photo } = require('./helpers');

const KEY = 'AIzaHTTP-SECRET-KEY-9999';
process.env.GEMINI_API_KEY = KEY;
const realFetch = globalThis.fetch;
const geminiCalls = [];
// Mock: toda chamada ao Gemini devolve 400 com a chave e o prompt ecoados (pior caso de vazamento)
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://generativelanguage.googleapis.com/')) {
    geminiCalls.push(url);
    const body = JSON.stringify({ error: { code: 400, message: `bad key ${KEY} model gemini-3.5-flash-lite prompt Você analisa` } });
    return { status: 400, headers: { get: () => null }, text: async () => body };
  }
  return realFetch(url, init);
};

const logs = [];
const origLog = console.log;
console.log = (...a) => logs.push(a.join(' '));
const app = require('../server/index');

let server, base;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  console.log = origLog;
});

async function post(fields) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (Buffer.isBuffer(v)) fd.append(k, new Blob([v]), 'foto.jpg');
    else fd.append(k, v);
  }
  const res = await realFetch(base + '/api/story', { method: 'POST', body: fd });
  return { status: res.status, text: await res.text() };
}

test('gera story (fallback quando a API falha) e não vaza nada', async () => {
  const r = await post({ photo: await photo(), consent: '1' });
  assert.equal(r.status, 200);
  const json = JSON.parse(r.text);
  assert.match(json.image, /^data:image\/jpeg;base64,/);
  assert.equal(json.source, 'fallback');
  assert.equal(geminiCalls.length, 1);
  assert.ok(!geminiCalls[0].includes(KEY));
  for (const s of [r.text.replace(json.image, ''), logs.join('\n')]) {
    assert.ok(!s.includes(KEY), 'chave');
    assert.ok(!s.includes('Você analisa'), 'prompt');
  }
});

test('erros para o usuário não expõem internos', async () => {
  const cases = [
    [{ photo: Buffer.from('não é imagem'), consent: '1' }, 415],
    [{ photo: await photo() }, 400],
    [{ consent: '1' }, 400],
  ];
  for (const [fields, status] of cases) {
    const r = await post(fields);
    assert.equal(r.status, status);
    const { error } = JSON.parse(r.text);
    assert.ok(error && error.length < 120);
    assert.doesNotMatch(r.text, /gemini|prompt|stack|Error:|at \w+ \(/i);
  }
});

test('rotas antigas de login/n8n foram removidas', async () => {
  for (const p of ['/api/me', '/auth/instagram', '/api/post']) {
    const res = await realFetch(base + p, { method: p === '/api/post' ? 'POST' : 'GET', redirect: 'manual' });
    assert.equal(res.status, 404, p);
  }
});
