// B2: validação do upload feita em código, antes de qualquer decodificação.
// O tipo vem dos magic bytes (nunca da extensão ou do Content-Type) e as dimensões
// vêm do cabeçalho, para recusar arquivos absurdos sem alocar memória.
const { userError } = require('./errors');

const MAX_BYTES = 10 * 1024 * 1024;
const MIN_SIDE = 320;
const MAX_SIDE = 8000;

function sniff(buf) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 16 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function pngHeader(buf) {
  if (buf.length < 33 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  let animated = false;
  // acTL antes do primeiro IDAT indica APNG
  for (let p = 8; p + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (type === 'acTL') animated = true;
    if (type === 'IDAT' || type === 'IEND') break;
    p += 12 + len;
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), animated };
}

function jpegHeader(buf) {
  let p = 2;
  while (p + 9 < buf.length) {
    if (buf[p] !== 0xff) return null;
    const marker = buf[p + 1];
    if (marker === 0xff) { p++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
    const len = buf.readUInt16BE(p + 2);
    if (len < 2) return null;
    // SOF0..SOF15, exceto DHT (C4), JPG (C8) e DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7), animated: false };
    if (marker === 0xda || marker === 0xd9) return null;
    p += 2 + len;
  }
  return null;
}

function webpHeader(buf) {
  if (buf.length < 30) return null;
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, animated: false };
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b = buf.subarray(21, 25);
    return {
      width: 1 + (b[0] | ((b[1] & 0x3f) << 8)),
      height: 1 + ((b[1] >> 6) | (b[2] << 2) | ((b[3] & 0x0f) << 10)),
      animated: false,
    };
  }
  if (chunk === 'VP8X') {
    return {
      animated: (buf[20] & 0x02) !== 0 || buf.includes(Buffer.from('ANIM')),
      width: 1 + buf.readUIntLE(24, 3),
      height: 1 + buf.readUIntLE(27, 3),
    };
  }
  return null;
}

const HEADERS = { png: pngHeader, jpeg: jpegHeader, webp: webpHeader };

// Retorna { type, width, height } ou lança StoryError com mensagem amigável.
function validateUpload(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw userError('type');
  if (buf.length > MAX_BYTES) throw userError('size', 413);
  const type = sniff(buf);
  if (!type) throw userError('type', 415);
  const h = HEADERS[type](buf);
  if (!h || !h.width || !h.height) throw userError('corrupt');
  if (h.animated) throw userError('animated');
  if (h.width < MIN_SIDE || h.height < MIN_SIDE || h.width > MAX_SIDE || h.height > MAX_SIDE) throw userError('dims');
  return { type, width: h.width, height: h.height };
}

module.exports = { validateUpload, sniff, MAX_BYTES, MIN_SIDE, MAX_SIDE };
