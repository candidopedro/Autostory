// B2: texto do usuário — limite, normalização, controle e bidi (inclui legenda bidi do conjunto adversarial).
const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeCaption, MAX } = require('../public/js/text');

test('remove caracteres bidi (ataque de inversão de texto)', () => {
  const evil = 'Promo‮gnp.exe‬ ⁦x⁩‏';
  const out = sanitizeCaption(evil);
  assert.doesNotMatch(out, /[‪-‮⁦-⁩‎‏]/);
  assert.equal(out, 'Promognp.exe x');
});

test('remove controle, normaliza NFC e limita o tamanho', () => {
  assert.equal(sanitizeCaption('a\u0000b\nc\td'), 'a b c d');
  assert.equal(sanitizeCaption('café'), 'café');
  assert.equal(Array.from(sanitizeCaption('🔥'.repeat(100))).length, MAX);
  assert.equal(sanitizeCaption(null), '');
});

test('mantém emojis compostos (ZWJ)', () => {
  assert.equal(sanitizeCaption('👩‍💻 oi'), '👩‍💻 oi');
});
