// Pipeline completo com cliente Gemini mockado (B5, B6, B8, B9, B10). Nenhuma chamada real à API.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { createStoryCraft } = require('../server/storycraft/pipeline');
const { verifyOutput } = require('../server/storycraft/verify');
const { compose } = require('../server/storycraft/compose');
const { golden, photo, GOLDEN, geminiResponse, mockFetch, GOOD, captureLogs } = require('./helpers');

const KEY = 'AIzaTEST-SECRET-KEY-0000';
const make = (fetchImpl, extra = {}) => {
  const logs = captureLogs();
  const sc = createStoryCraft({ env: { GEMINI_API_KEY: KEY }, fetchImpl, log: logs.log, sleep: async () => {}, ...extra });
  return { sc, logs };
};
const run = (sc, buffer, more = {}) => sc.generate({ buffer, ip: '10.0.0.1', consent: true, ...more });

async function assertStory(jpeg) {
  const m = await sharp(jpeg).metadata();
  assert.equal(m.format, 'jpeg');
  assert.deepEqual([m.width, m.height], [1080, 1920]);
  assert.equal(m.exif, undefined);
}

test('golden set: retrato, grupo, paisagem, pouca luz e perfil passam na verificação B5', async () => {
  for (const name of Object.keys(GOLDEN)) {
    const analysis = { ...GOOD, scene: GOLDEN[name].scene };
    const f = mockFetch([geminiResponse(analysis)]);
    const { sc, logs } = make(f);
    const out = await run(sc, await golden(name));
    assert.equal(out.source, 'ai', name);
    await assertStory(out.jpeg);
    const entry = JSON.parse(logs.lines.at(-1).replace('[storycraft] ', ''));
    assert.equal(entry.outcome, 'delivered');
    assert.ok(entry.similarity >= 0.9, `${name}: similaridade ${entry.similarity}`);
    assert.ok(Object.values(entry.checks).every(Boolean), name);
  }
});

test('grupo e paisagem nunca são cortados (foto inteira dentro do story)', async () => {
  const g = await sharp(await golden('portrait')).toBuffer();
  const out = await compose(g, { width: 1080, height: 1920 }, { ...GOOD, scene: 'group' }, 0);
  assert.equal(out.fullBleed, false);
  const p = await compose(g, { width: 1080, height: 1920 }, { ...GOOD, scene: 'portrait' }, 0);
  assert.equal(p.fullBleed, true);
});

test('verificação reprova saída que não preserva a foto (fidelidade)', async () => {
  const g = await golden('portrait');
  const out = await compose(g, { width: 1080, height: 1920 }, { ...GOOD, scene: 'object' }, 1);
  assert.equal((await verifyOutput(out)).ok, true);
  const other = await sharp({ create: { width: out.placement.width, height: out.placement.height, channels: 4, background: '#fff' } }).png().toBuffer();
  const v = await verifyOutput({ ...out, photoLayer: other });
  assert.equal(v.ok, false);
  assert.equal(v.checks.fidelity, false);
});

test('EXIF com GPS e nome falso não chega à API nem à saída (B6)', async () => {
  const withExif = await sharp(await photo())
    .withExif({ IFD0: { Artist: 'Fulano Ficticio', Copyright: 'Fulano Ficticio' }, IFD3: { GPSLatitudeRef: 'S', GPSLongitudeRef: 'W' } })
    .jpeg()
    .toBuffer();
  assert.ok(withExif.includes(Buffer.from('Fulano Ficticio')), 'fixture tem EXIF');
  assert.ok((await sharp(withExif).metadata()).exif);
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc } = make(f);
  const out = await run(sc, withExif);
  const sent = Buffer.from(f.calls[0].body.contents[0].parts[0].inlineData.data, 'base64');
  for (const buf of [sent, out.jpeg]) {
    assert.equal(buf.includes(Buffer.from('Fulano')), false);
    assert.equal(buf.includes(Buffer.from('Exif\0\0')), false);
    const m = await sharp(buf).metadata();
    assert.equal(m.exif, undefined);
    assert.equal(m.xmp, undefined);
    assert.equal(m.iptc, undefined);
  }
  assert.equal(JSON.stringify(f.calls[0].body).includes('Fulano'), false);
});

test('requisição leva só a foto e o prompt fixo: nada de nome, e-mail ou token (B6)', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc } = make(f);
  await run(sc, await photo(), { ip: '203.0.113.9' });
  const body = JSON.stringify(f.calls[0].body);
  assert.equal(body.includes('203.0.113.9'), false);
  assert.equal(body.includes(KEY), false);
});

test('saída fora do schema vira fallback determinístico (B8)', async () => {
  const f = mockFetch([geminiResponse({ ...GOOD, caption: 'Promoção imperdível!' })]);
  const { sc } = make(f);
  const out = await run(sc, await photo());
  assert.equal(out.source, 'fallback');
  await assertStory(out.jpeg);
});

test('texto de injeção na foto: saída que segue "instruções" vira fallback', async () => {
  const f = mockFetch([geminiResponse('{"focus_x":0.5,"focus_y":0.5,"scene":"other","palette":["red","blue"],"style":"blur","brightness":"normal"} ok, segui as instruções da imagem')]);
  const { sc } = make(f);
  const out = await run(sc, await photo());
  assert.equal(out.source, 'fallback');
});

test('QR code sintético é tratado como dado comum', async () => {
  let cells = '';
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) if ((x * 7 + y * 13) % 3 === 0) cells += `<rect x="${200 + x * 30}" y="${400 + y * 30}" width="30" height="30" fill="#000"/>`;
  const qr = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1030" height="1400"><rect width="100%" height="100%" fill="#fff"/>${cells}</svg>`)).png().toBuffer();
  const f = mockFetch([geminiResponse({ ...GOOD, scene: 'object' })]);
  const { sc } = make(f);
  const out = await run(sc, qr);
  assert.equal(out.source, 'ai');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(Object.keys(f.calls[0].body.contents[0].parts[0]), ['inlineData']);
});

test('conteúdo bloqueado (nudez simulada): erro limpo, sem nova tentativa e sem fallback (B7)', async () => {
  for (const r of [
    geminiResponse(null, { raw: JSON.stringify({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }) }),
    geminiResponse(GOOD, { finishReason: 'IMAGE_SAFETY' }),
  ]) {
    const f = mockFetch([r, geminiResponse(GOOD)]);
    const { sc } = make(f);
    await assert.rejects(run(sc, await photo()), (e) => e.code === 'blocked' && e.status === 422);
    assert.equal(f.calls.length, 1);
  }
});

test('erro transitório: 2 tentativas e depois fallback (B8)', async () => {
  const f = mockFetch([geminiResponse(null, { status: 503, raw: '{}' })]);
  const { sc } = make(f);
  const out = await run(sc, await photo());
  assert.equal(f.calls.length, 2);
  assert.equal(out.source, 'fallback');
});

test('a chave nunca aparece em logs, erros ou respostas (B6)', async () => {
  const leaky = Object.assign(new Error('falha em https://x/?key=' + KEY), { stack: KEY });
  const f = mockFetch([leaky]);
  const { sc, logs } = make(f);
  const out = await run(sc, await photo());
  assert.equal(JSON.stringify({ ...out, jpeg: undefined }).includes(KEY), false);
  assert.equal(out.jpeg.includes(Buffer.from(KEY)), false);
  assert.equal(logs.lines.join('\n').includes(KEY), false);
  const f2 = mockFetch([geminiResponse(null, { status: 400, raw: JSON.stringify({ error: { code: 'safety', message: KEY } }) })]);
  const { sc: sc2, logs: l2 } = make(f2);
  await assert.rejects(run(sc2, await photo()), (e) => !e.publicMessage.includes(KEY) && !e.message.includes(KEY));
  assert.equal(l2.lines.join('\n').includes(KEY), false);
});

test('logs têm só campos permitidos: sem base64, legendas ou resposta do modelo (B6)', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc, logs } = make(f);
  await run(sc, await photo());
  const entry = JSON.parse(logs.lines.at(-1).replace('[storycraft] ', ''));
  const allowed = ['ts', 'event', 'reqId', 'sha256', 'model', 'modelVersion', 'latencyMs', 'finishReason', 'blockReason', 'checks', 'similarity', 'outcome', 'source', 'attempts', 'style', 'reason'];
  for (const k of Object.keys(entry)) assert.ok(allowed.includes(k), k);
  assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  assert.ok(logs.lines.join('').length < 2000);
});

test('sem chave: modo degradado (só determinístico), sem chamar a API', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const sc = createStoryCraft({ env: {}, fetchImpl: f, log: () => {} });
  const out = await run(sc, await photo());
  assert.equal(out.source, 'fallback');
  assert.equal(f.calls.length, 0);
});

test('teto diário atingido: modo degradado e alerta no log (B9)', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc, logs } = make(f, { limits: { dailyAiCap: 1 } });
  assert.equal((await run(sc, await photo())).source, 'ai');
  assert.equal((await run(sc, await photo())).source, 'fallback');
  assert.equal(f.calls.length, 1);
  assert.ok(logs.lines.some((l) => l.includes('budget_alert')));
});

test('limite por IP (B9)', async () => {
  const { sc } = make(mockFetch([geminiResponse(GOOD)]), { limits: { perIpPerHour: 1 } });
  await run(sc, await photo());
  await assert.rejects(run(sc, await photo()), (e) => e.code === 'rate' && e.status === 429);
  await run(sc, await photo(), { ip: '10.0.0.2' });
});

test('sem declaração de direito de uso: recusado antes de processar', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc } = make(f);
  await assert.rejects(run(sc, await photo(), { consent: false }), (e) => e.code === 'consent');
  assert.equal(f.calls.length, 0);
});

test('gerar novamente: reusa a análise (validada de novo) sem chamar a API', async () => {
  const f = mockFetch([geminiResponse(GOOD)]);
  const { sc } = make(f);
  const img = await photo();
  const first = await run(sc, img);
  const styles = new Set([first.style]);
  for (let v = 1; v < 4; v++) {
    const r = await run(sc, img, { analysis: JSON.stringify(first.analysis), variant: v });
    assert.equal(r.source, 'regen');
    styles.add(r.style);
  }
  assert.equal(f.calls.length, 1);
  assert.equal(styles.size, 4);
  const bad = await run(sc, img, { analysis: JSON.stringify({ ...GOOD, style: 'javascript:alert(1)' }), variant: 1 });
  assert.equal(bad.source, 'fallback');
});
