// B1.5 opção (1): composição determinística em código. O modelo não gera nem edita pixels;
// o story é feito só com os pixels do usuário (recortados/redimensionados) + fundo genérico.
const sharp = require('sharp');
const { PALETTE, STYLES } = require('./schema');

const W = 1080;
const H = 1920;
// Áreas cobertas pela interface do Instagram (topo: perfil/barra; base: resposta/compartilhar).
const SAFE_TOP = 220;
const SAFE_BOTTOM = 380;
const NEAR_STORY = [0.5, 0.65]; // proporção (L/A) próxima de 9:16 permite foto inteira na tela
const KEEP_WHOLE = ['group', 'landscape']; // não cortar: pessoas ou paisagem poderiam sair do quadro

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hex = (name) => PALETTE[name] || '#222222';

function shade(color, f) {
  const n = parseInt(color.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => clamp(Math.round(f < 0 ? x * (1 + f) : x + (255 - x) * f), 0, 255));
  return '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
}

// "Gerar novamente": percorre estilos e paletas a partir da escolha da análise, sem nova chamada ao modelo.
function pickVariant(analysis, variant = 0) {
  const order = [analysis.style, ...STYLES.filter((s) => s !== analysis.style)];
  const style = order[variant % order.length];
  const swap = Math.floor(variant / order.length) % 2 === 1;
  const [a, b] = swap ? [analysis.palette[1], analysis.palette[0]] : analysis.palette;
  return { style, colors: [hex(a), hex(b)], tint: swap };
}

async function backgroundLayer(style, photo, colors, brightness, tint) {
  if (style === 'blur') {
    const dim = brightness === 'bright' ? 0.72 : brightness === 'dark' ? 0.95 : 0.82;
    const blurred = sharp(photo).resize(W, H, { fit: 'cover' }).blur(48).modulate({ brightness: dim });
    if (!tint) return blurred.png().toBuffer();
    // variação: véu com a cor da paleta por cima do desfoque
    const veil = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${colors[0]}" fill-opacity="0.45"/></svg>`);
    return sharp(await blurred.png().toBuffer()).composite([{ input: veil }]).png().toBuffer();
  }
  let svg;
  if (style === 'gradient') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  } else if (style === 'frame') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><radialGradient id="g" cx="0.5" cy="0.45" r="0.8">
      <stop offset="0" stop-color="${shade(colors[0], 0.18)}"/><stop offset="1" stop-color="${shade(colors[0], -0.25)}"/></radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  } else {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${colors[0]}"/></svg>`;
  }
  return sharp(Buffer.from(svg)).png().toBuffer();
}

// Foto inteira na tela, recortada em torno do foco (só quando a proporção já é próxima de 9:16).
async function coverLayer(photo, w, h, fx, fy) {
  const scale = Math.max(W / w, H / h);
  const sw = Math.round(w * scale), sh = Math.round(h * scale);
  const left = clamp(Math.round(fx * sw - W / 2), 0, sw - W);
  const top = clamp(Math.round(fy * sh - H / 2), 0, sh - H);
  const buf = await sharp(photo).resize(sw, sh).extract({ left, top, width: W, height: H }).png().toBuffer();
  return { buf, left: 0, top: 0, width: W, height: H, radius: 0 };
}

// Foto inteira (sem corte) dentro da área segura, com cantos arredondados.
async function cardLayer(photo, w, h, framed) {
  const pad = framed ? 28 : 0;
  const maxW = 960 - pad * 2;
  const maxH = H - SAFE_TOP - SAFE_BOTTOM - pad * 2;
  const s = Math.min(maxW / w, maxH / h);
  const pw = Math.round(w * s), ph = Math.round(h * s);
  const radius = framed ? 10 : 36;
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}"><rect width="${pw}" height="${ph}" rx="${radius}" ry="${radius}"/></svg>`);
  const buf = await sharp(photo).resize(pw, ph).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  const left = Math.round((W - pw) / 2);
  const top = Math.round(SAFE_TOP + (H - SAFE_TOP - SAFE_BOTTOM - ph) / 2);
  return { buf, left, top, width: pw, height: ph, radius, pad };
}

async function compose(photo, size, analysis, variant = 0) {
  const { style, colors, tint } = pickVariant(analysis, variant);
  const ratio = size.width / size.height;
  const fullBleed = style === 'blur' && ratio >= NEAR_STORY[0] && ratio <= NEAR_STORY[1] && !KEEP_WHOLE.includes(analysis.scene);

  const base = await backgroundLayer(style, photo, colors, analysis.brightness, tint);
  const layers = [];
  let fg;
  if (fullBleed) {
    fg = await coverLayer(photo, size.width, size.height, analysis.focus_x, analysis.focus_y);
    layers.push({ input: fg.buf, left: 0, top: 0 });
  } else {
    const framed = style === 'frame';
    fg = await cardLayer(photo, size.width, size.height, framed);
    const p = fg.pad || 0;
    const fw = fg.width + p * 2, fh = fg.height + p * 2;
    const shadow = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${fw + 120}" height="${fh + 120}">
      <rect x="60" y="76" width="${fw}" height="${fh}" rx="${fg.radius + p}" fill="#000" fill-opacity="0.45"/></svg>`);
    layers.push({ input: await sharp(shadow).blur(26).png().toBuffer(), left: fg.left - p - 60, top: fg.top - p - 60 });
    if (framed) {
      const frame = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${fw}" height="${fh}"><rect width="${fw}" height="${fh}" rx="${fg.radius + 8}" fill="#fbfaf7"/></svg>`);
      layers.push({ input: frame, left: fg.left - p, top: fg.top - p });
    }
    layers.push({ input: fg.buf, left: fg.left, top: fg.top });
  }

  const jpeg = await sharp(base).composite(layers).flatten({ background: colors[0] }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  return {
    jpeg,
    style,
    fullBleed,
    placement: { left: fg.left, top: fg.top, width: fg.width, height: fg.height, radius: fg.radius },
    photoLayer: fg.buf,
  };
}

module.exports = { compose, pickVariant, W, H, SAFE_TOP, SAFE_BOTTOM };
