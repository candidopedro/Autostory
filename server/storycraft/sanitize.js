// B2/B6: decodificação segura e recodificação do zero, sem metadados (EXIF/XMP/IPTC/GPS/ICC).
const crypto = require('crypto');
const sharp = require('sharp');
const { userError } = require('./errors');

sharp.cache(false); // não manter fotos de usuários em cache de memória

// Limite de pixels decodificados (proteção contra decompression bomb).
// 40 MP cobre fotos de celular atuais; acima disso a foto é recusada antes de alocar memória.
const PIXEL_LIMIT = 40_000_000;
const FULL_SIDE = 2160; // usada na composição
const ANALYSIS_SIDE = 1024; // enviada ao modelo: o suficiente para análise, menos dados enviados

const decodeOpts = () => ({ limitInputPixels: PIXEL_LIMIT, failOn: 'truncated', animated: false });

// Perfil ICC: tamanho declarado no cabeçalho deve bater e a assinatura 'acsp' deve existir.
function validIcc(icc) {
  return Buffer.isBuffer(icc) && icc.length >= 128 && icc.readUInt32BE(0) === icc.length && icc.toString('latin1', 36, 40) === 'acsp';
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function sanitize(buf, declared) {
  // Primeiro pelo cabeçalho (sem alocar); o limitInputPixels do sharp é a segunda barreira.
  if (declared.width * declared.height > PIXEL_LIMIT) throw userError('dims');
  let meta;
  try {
    meta = await sharp(buf, decodeOpts()).metadata();
  } catch {
    throw userError('corrupt');
  }
  if (meta.format !== declared.type) throw userError('type', 415); // conteúdo não bate com os magic bytes
  if ((meta.pages || 1) > 1) throw userError('animated');
  if (meta.width * meta.height > PIXEL_LIMIT) throw userError('dims');
  if (meta.icc && !validIcc(meta.icc)) throw userError('corrupt');

  let full;
  try {
    // rotate() aplica a orientação do EXIF e o descarta; sem withMetadata() nada é copiado.
    full = await sharp(buf, decodeOpts())
      .rotate()
      .resize({ width: FULL_SIDE, height: FULL_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw userError('corrupt');
  }
  const analysis = await sharp(full.data)
    .resize({ width: ANALYSIS_SIDE, height: ANALYSIS_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();

  return {
    full: full.data,
    width: full.info.width,
    height: full.info.height,
    analysis,
    inputSha256: sha256(buf),
  };
}

module.exports = { sanitize, validIcc, sha256, PIXEL_LIMIT };
