// B2 + conjunto adversarial (B10): magic bytes, poliglota, truncado, dimensões absurdas, bomba, animado, ICC.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { validateUpload } = require('../server/storycraft/upload');
const { sanitize } = require('../server/storycraft/sanitize');
const { photo } = require('./helpers');

const code = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.code;
  }
  return 'ok';
};
const codeAsync = async (p) => p.then(() => 'ok', (e) => e.code);

test('aceita JPEG, PNG e WebP pelos magic bytes', async () => {
  for (const format of ['jpeg', 'png', 'webp']) {
    const buf = await photo({ format });
    const v = validateUpload(buf);
    assert.equal(v.type, format);
    assert.deepEqual([v.width, v.height], [1200, 1600]);
  }
});

test('recusa arquivo que não é imagem, mesmo com nome .jpg', () => {
  assert.equal(code(() => validateUpload(Buffer.from('<html><script>alert(1)</script></html>'))), 'type');
  assert.equal(code(() => validateUpload(Buffer.from('GIF89a' + 'x'.repeat(100)))), 'type');
});

test('recusa arquivo acima de 10 MB', () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 1);
  big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  assert.equal(code(() => validateUpload(big)), 'size');
});

test('recusa dimensões fora de 320–8000 px', async () => {
  assert.equal(code(() => validateUpload(sharpSync(100, 100))), 'dims');
});
function sharpSync() {
  // PNG 100x100 mínimo montado à mão (só o cabeçalho importa para a validação)
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(100, 16); b.writeUInt32BE(100, 20);
  return b;
}

test('JPEG com dimensões absurdas no cabeçalho é recusado sem decodificar', () => {
  // SOI + SOF0 declarando 65000 x 65000
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0xfd, 0xe8, 0xfd, 0xe8, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  assert.equal(code(() => validateUpload(b)), 'dims');
});

test('PNG truncado é recusado', async () => {
  const full = await photo({ format: 'png' });
  const cut = full.subarray(0, Math.floor(full.length / 2));
  const v = validateUpload(cut);
  assert.equal(await codeAsync(sanitize(cut, v)), 'corrupt');
});

test('bomba de descompressão (PNG pequeno com muitos pixels) é recusada', async () => {
  const bomb = await sharp({ create: { width: 7000, height: 6500, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
  assert.ok(bomb.length < 1024 * 1024, 'arquivo pequeno');
  const v = validateUpload(bomb);
  assert.equal(await codeAsync(sanitize(bomb, v)), 'dims');
});

test('PNG animado (APNG) é recusado', async () => {
  const png = await photo({ format: 'png' });
  const actl = Buffer.alloc(20);
  actl.writeUInt32BE(8, 0); actl.write('acTL', 4, 'latin1'); actl.writeUInt32BE(2, 8); actl.writeUInt32BE(0, 12);
  const apng = Buffer.concat([png.subarray(0, 33), actl, png.subarray(33)]);
  assert.equal(code(() => validateUpload(apng)), 'animated');
});

test('WebP animado (VP8X com flag de animação + ANIM) é recusado', () => {
  const vp8x = Buffer.alloc(18);
  vp8x.write('VP8X', 0, 'latin1'); vp8x.writeUInt32LE(10, 4); vp8x[8] = 0x02; vp8x.writeUIntLE(399, 12, 3); vp8x.writeUIntLE(399, 15, 3);
  const anim = Buffer.alloc(14);
  anim.write('ANIM', 0, 'latin1'); anim.writeUInt32LE(6, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, anim]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length, 4);
  assert.equal(code(() => validateUpload(Buffer.concat([head, body]))), 'animated');
});

test('poliglota: conteúdo anexado não sobrevive à recodificação', async () => {
  const png = await photo({ format: 'png' });
  const payload = Buffer.from('<script>alert("polyglot")</script>PK\u0003\u0004evil.zip');
  const poly = Buffer.concat([png, payload]);
  const clean = await sanitize(poly, validateUpload(poly));
  assert.equal(clean.full.includes(Buffer.from('polyglot')), false);
  assert.equal(clean.analysis.includes(Buffer.from('polyglot')), false);
});

test('magic bytes de JPEG com conteúdo PNG é recusado', async () => {
  const png = await photo({ format: 'png' });
  const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x06, 0x40, 0x04, 0xb0, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), png]);
  const v = validateUpload(fake);
  assert.notEqual(await codeAsync(sanitize(fake, v)), 'ok');
});

test('perfil ICC inválido é recusado', async () => {
  const jpg = await photo();
  const garbage = Buffer.alloc(200, 0x41);
  const data = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'latin1'), Buffer.from([1, 1]), garbage]);
  const seg = Buffer.alloc(4);
  seg[0] = 0xff; seg[1] = 0xe2; seg.writeUInt16BE(data.length + 2, 2);
  const bad = Buffer.concat([jpg.subarray(0, 2), seg, data, jpg.subarray(2)]);
  assert.equal(await codeAsync(sanitize(bad, validateUpload(bad))), 'corrupt');
});

test('a foto sanitizada não tem EXIF/GPS (antes de qualquer outro passo)', async () => {
  const withExif = await sharp(await photo())
    .withExif({ IFD0: { Artist: 'Fulano Ficticio' }, IFD3: { GPSLatitudeRef: 'S' } })
    .jpeg()
    .toBuffer();
  const clean = await sanitize(withExif, validateUpload(withExif));
  for (const buf of [clean.full, clean.analysis]) {
    const m = await sharp(buf).metadata();
    assert.equal(m.exif, undefined);
    assert.equal(buf.includes(Buffer.from('Fulano')), false);
  }
});

test('foto com perfil ICC válido (sRGB) é aceita', async () => {
  const jpg = await sharp(await photo()).withIccProfile('srgb').jpeg().toBuffer();
  assert.ok((await sharp(jpg).metadata()).icc);
  const clean = await sanitize(jpg, validateUpload(jpg));
  assert.equal((await sharp(clean.full).metadata()).icc, undefined);
});
