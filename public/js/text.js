// Texto do usuário no story (AGENTS.md B2/B3): é dado, nunca instrução, e só é desenhado por código.
// Limite de tamanho, normalização Unicode e remoção de caracteres de controle e de direção (bidi).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StoryText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX = 60;
  const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
  // marcas e isolamentos bidi, espaço de largura zero e BOM (ZWJ fica: é usado em emojis)
  const INVISIBLE = /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  function sanitizeCaption(input) {
    if (typeof input !== 'string') return '';
    const s = input.normalize('NFC').replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    return Array.from(s).slice(0, MAX).join('');
  }
  return { sanitizeCaption, MAX };
});
