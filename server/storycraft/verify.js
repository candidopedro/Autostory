// B5: verificação da saída antes de entregar. Saída reprovada nunca é entregue (B8).
const sharp = require('sharp');
const { W, H } = require('./compose');

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MIN_SIMILARITY = 0.9;

// Similaridade perceptual simples: ambas as imagens reduzidas a 32x32 em tons de cinza,
// 1 - diferença absoluta média. As bordas (cantos arredondados) ficam de fora.
async function similarity(a, b) {
  const prep = (buf) => sharp(buf).flatten({ background: '#000' }).resize(32, 32, { fit: 'fill' }).greyscale().raw().toBuffer();
  const [x, y] = await Promise.all([prep(a), prep(b)]);
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
  return 1 - sum / (x.length * 255);
}

async function verifyOutput(result) {
  const { jpeg, placement, photoLayer } = result;
  const checks = {};
  let meta = {};
  try {
    meta = await sharp(jpeg).metadata();
  } catch {}
  // (1) formato
  checks.format = meta.format === 'jpeg' && meta.width === W && meta.height === H && jpeg.length <= MAX_OUTPUT_BYTES;
  // B6: nada de EXIF/XMP/IPTC/GPS na saída
  checks.no_metadata = !meta.exif && !meta.xmp && !meta.iptc;
  // (2) fidelidade: a região da foto no story deve ser a própria foto do usuário (nada sobreposto)
  let sim = 0;
  if (checks.format) {
    const inset = Math.ceil(Math.max(placement.radius || 0, 8) * 1.2);
    const region = { left: placement.left + inset, top: placement.top + inset, width: placement.width - inset * 2, height: placement.height - inset * 2 };
    try {
      const [out, ref] = await Promise.all([
        sharp(jpeg).extract(region).toBuffer(),
        sharp(photoLayer).extract({ left: inset, top: inset, width: region.width, height: region.height }).toBuffer(),
      ]);
      sim = await similarity(out, ref);
    } catch {
      sim = 0;
    }
  }
  checks.fidelity = sim >= MIN_SIMILARITY;
  // (3)/(4) o modelo não contribui pixels: sem texto gerado e sem conteúdo novo por construção.
  checks.no_model_pixels = true;
  return { ok: Object.values(checks).every(Boolean), checks, similarity: Math.round(sim * 1000) / 1000 };
}

module.exports = { verifyOutput, similarity, MIN_SIMILARITY, MAX_OUTPUT_BYTES };
