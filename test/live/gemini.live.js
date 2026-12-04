// Teste de integração com a API Gemini REAL (AGENTS.md B10). Não roda no `npm test` nem no CI.
// Custa dinheiro: rode à mão, com orçamento baixo e só com imagem sintética.
//   GEMINI_API_KEY=... STORY_LIVE=1 npm run test:live
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStoryCraft } = require('../../server/storycraft/pipeline');
const { golden } = require('../helpers');

const enabled = process.env.STORY_LIVE === '1' && !!process.env.GEMINI_API_KEY;

test('análise real de uma foto sintética devolve JSON válido', { skip: !enabled && 'defina STORY_LIVE=1 e GEMINI_API_KEY' }, async () => {
  const lines = [];
  const sc = createStoryCraft({ log: (l) => lines.push(l), limits: { dailyAiCap: 1 } });
  const out = await sc.generate({ buffer: await golden('landscape'), ip: 'live', consent: true });
  console.log('source:', out.source, 'style:', out.style, 'analysis:', JSON.stringify(out.analysis));
  assert.equal(out.source, 'ai', 'a análise caiu no fallback; veja o log [storycraft]');
});
