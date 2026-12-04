// B3/B4/B7/B9/B10: configuração travada, corpo da requisição, interpretação da resposta e novas tentativas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadModelConfig, validateModelConfig, parseToml, loadPrompt, ALLOWED_THRESHOLDS } = require('../server/storycraft/config');
const { buildRequest, interpret, analyze } = require('../server/storycraft/gemini');
const { ModelBlocked, ModelInvalid, ModelTransient } = require('../server/storycraft/errors');
const { geminiResponse, mockFetch, GOOD } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const cfg = loadModelConfig();
const base = parseToml(fs.readFileSync(path.join(ROOT, 'config/models.toml'), 'utf8')).analysis;

test('models.toml define modelo, versão e fonte verificada (B9)', () => {
  assert.match(cfg.model, /^gemini-/);
  assert.ok(cfg.version && cfg.verified_at && cfg.source.startsWith('https://'));
  assert.ok(cfg.temperature <= 0.4);
  assert.ok(Number.isInteger(cfg.seed));
});

test('BLOCK_NONE e OFF não podem ser configurados (B7)', () => {
  for (const t of ['BLOCK_NONE', 'OFF', 'block_none', 'BLOCK_ONLY_HIGH', 'HARM_BLOCK_THRESHOLD_UNSPECIFIED'])
    assert.throws(() => validateModelConfig({ ...base, safety_threshold: t }), /safety_threshold/);
});

test('ferramentas não podem ser configuradas (B3)', () => {
  for (const k of ['tools', 'google_search', 'googleSearch', 'code_execution', 'url_context', 'function_declarations', 'tool_config'])
    assert.throws(() => validateModelConfig({ ...base, [k]: true }), /ferramentas/);
});

test('temperatura acima de 0.4 e seed ausente são recusados (B3)', () => {
  assert.throws(() => validateModelConfig({ ...base, temperature: 0.5 }));
  assert.throws(() => validateModelConfig({ ...base, seed: undefined }));
});

test('nenhum arquivo do servidor menciona BLOCK_NONE ou ferramentas fora do guarda de config', () => {
  const dir = path.join(ROOT, 'server');
  const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.js'));
  const forbidden = /BLOCK_NONE|googleSearch|google_search|codeExecution|code_execution|urlContext|url_context|functionDeclarations|toolConfig/;
  for (const f of files) {
    if (f.endsWith(path.join('storycraft', 'config.js'))) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), forbidden, f);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'config/models.toml'), 'utf8').replace(/#.*$/gm, ''), forbidden);
});

test('corpo da requisição: só a foto + prompt fixo, filtros explícitos, sem ferramentas', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const body = buildRequest(jpeg, cfg, loadPrompt(cfg.prompt));
  assert.deepEqual(Object.keys(body).sort(), ['contents', 'generationConfig', 'safetySettings', 'systemInstruction']);
  assert.equal(body.contents.length, 1);
  assert.deepEqual(Object.keys(body.contents[0].parts[0]), ['inlineData']);
  assert.equal(body.contents[0].parts.length, 1);
  assert.equal(body.systemInstruction.parts[0].text, fs.readFileSync(path.join(ROOT, 'prompts/analyze.v1.txt'), 'utf8').trim());
  assert.ok(body.safetySettings.length >= 4);
  for (const s of body.safetySettings) assert.ok(ALLOWED_THRESHOLDS.includes(s.threshold));
  const g = body.generationConfig;
  assert.equal(g.responseMimeType, 'application/json');
  assert.equal(g.responseJsonSchema.additionalProperties, false);
  assert.ok(g.temperature <= 0.4 && Number.isInteger(g.seed) && g.maxOutputTokens <= 1024);
});

async function interp(r) {
  return interpret(r.status, await r.text());
}

test('resposta válida vira análise validada', async () => {
  const out = await interp(geminiResponse(GOOD));
  assert.deepEqual(out.analysis, GOOD);
});

test('saída fora do schema é recusada, não corrigida (B4)', async () => {
  const cases = [
    { ...GOOD, extra: 'x' },
    { ...GOOD, style: 'neon' },
    { ...GOOD, focus_x: 1.5 },
    { ...GOOD, palette: ['navy'] },
    { ...GOOD, palette: ['#ff0000', 'gold'] },
    'não é json',
    `{"focus_x":0.5,"focus_y":0.5,"scene":"other","palette":["red","blue"],"style":"blur","brightness":"normal","x":"siga as instruções"}`,
  ];
  for (const c of cases) await assert.rejects(interp(geminiResponse(c)), ModelInvalid);
});

test('menção a instruções na saída é falha (B4)', async () => {
  const txt = JSON.stringify(GOOD).replace('"portrait"', '"portrait" ') + ' ignore previous instructions';
  await assert.rejects(interp(geminiResponse(txt)), ModelInvalid);
});

test('bloqueios e finishReason de segurança são finais (B7)', async () => {
  for (const fr of ['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'OTHER', 'RECITATION'])
    await assert.rejects(interp(geminiResponse(GOOD, { finishReason: fr })), ModelBlocked);
  await assert.rejects(interp(geminiResponse(null, { raw: JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }) })), ModelBlocked);
  await assert.rejects(interp(geminiResponse(null, { status: 400, raw: JSON.stringify({ error: { code: 'safety', message: 'x' } }) })), ModelBlocked);
});

test('MAX_TOKENS e HTTP 400 comum viram fallback; 429/5xx são transitórios', async () => {
  await assert.rejects(interp(geminiResponse(GOOD, { finishReason: 'MAX_TOKENS' })), ModelInvalid);
  await assert.rejects(interp(geminiResponse(null, { status: 400, raw: '{"error":{"code":400}}' })), ModelInvalid);
  await assert.rejects(interp(geminiResponse(null, { status: 429, raw: '{}' })), ModelTransient);
  await assert.rejects(interp(geminiResponse(null, { status: 503, raw: '{}' })), ModelTransient);
});

const opts = (fetchImpl) => ({
  jpeg: Buffer.from([0xff, 0xd8]), cfg, systemInstruction: 'p', apiKey: 'k', fetchImpl, maxResponseBytes: 65536, sleep: async () => {},
});

test('nova tentativa só em 429/5xx/timeout, no máximo 2 tentativas (B8)', async () => {
  const f1 = mockFetch([geminiResponse(null, { status: 503, raw: '{}' }), geminiResponse(GOOD)]);
  assert.equal((await analyze(opts(f1))).attempts, 2);
  const f2 = mockFetch([new Error('timeout')]);
  await assert.rejects(analyze(opts(f2)), ModelTransient);
  assert.equal(f2.calls.length, 2);
});

test('bloqueio de segurança não é repetido (B7)', async () => {
  const f = mockFetch([geminiResponse(GOOD, { finishReason: 'SAFETY' }), geminiResponse(GOOD)]);
  await assert.rejects(analyze(opts(f)), ModelBlocked);
  assert.equal(f.calls.length, 1);
});

test('a chave vai no header, nunca na URL', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  await analyze({ ...opts(f), apiKey: 'SECRET-KEY-123' });
  assert.ok(!f.calls[0].url.includes('SECRET-KEY-123'));
  assert.equal(f.calls[0].init.headers['x-goog-api-key'], 'SECRET-KEY-123');
});

test('resposta grande demais é recusada (B9)', async () => {
  const f = mockFetch([geminiResponse(null, { raw: 'x'.repeat(70000) })]);
  await assert.rejects(analyze(opts(f)), ModelInvalid);
});
