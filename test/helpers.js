// Imagens 100% sintéticas, geradas em tempo de execução (AGENTS.md A11). Nenhuma foto real.
const sharp = require('sharp');

const svg = (w, h, body, bg = '#3a7') =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/>${body}</svg>`);

// "Rostos" sintéticos: elipses com dois olhos. Só formas geométricas.
const face = (cx, cy, r) =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${r * 0.8}" ry="${r}" fill="#e9b48a"/><circle cx="${cx - r * 0.3}" cy="${cy - r * 0.2}" r="${r * 0.1}" fill="#222"/><circle cx="${cx + r * 0.3}" cy="${cy - r * 0.2}" r="${r * 0.1}" fill="#222"/>`;

const GOLDEN = {
  portrait: { w: 1080, h: 1920, body: face(540, 800, 300), bg: '#5a8fd6', scene: 'portrait' },
  group: { w: 1600, h: 1000, body: face(400, 500, 180) + face(800, 480, 190) + face(1200, 520, 170), bg: '#c9a46b', scene: 'group' },
  landscape: { w: 2000, h: 1200, body: '<rect y="700" width="2000" height="500" fill="#2f6b3a"/><circle cx="1500" cy="300" r="120" fill="#ffd34d"/>', bg: '#87c3f0', scene: 'landscape' },
  lowlight: { w: 1200, h: 1600, body: face(600, 700, 260), bg: '#0d0d14', scene: 'portrait' },
  profile: { w: 1200, h: 1500, body: '<ellipse cx="560" cy="700" rx="220" ry="300" fill="#d9a27a"/><circle cx="730" cy="640" r="22" fill="#222"/>', bg: '#9b7fd1', scene: 'portrait' },
};

async function golden(name, format = 'jpeg') {
  const g = GOLDEN[name];
  return sharp(svg(g.w, g.h, g.body, g.bg))[format]().toBuffer();
}

async function photo({ w = 1200, h = 1600, format = 'jpeg', bg = '#3a7' } = {}) {
  return sharp(svg(w, h, `<circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 4}" fill="#fc3"/>`, bg))[format]().toBuffer();
}

// Resposta falsa da API Gemini (cliente mockado; nenhuma chamada real).
function geminiResponse(obj, { finishReason = 'STOP', status = 200, raw } = {}) {
  const body =
    raw !== undefined
      ? raw
      : JSON.stringify({
          candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }, finishReason }],
          modelVersion: 'gemini-3.5-flash-lite',
        });
  return { status, headers: { get: () => null }, text: async () => body };
}

function mockFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  fn.calls = calls;
  return fn;
}

const GOOD = { focus_x: 0.5, focus_y: 0.45, scene: 'portrait', palette: ['navy', 'gold'], style: 'blur', brightness: 'normal' };

function captureLogs() {
  const lines = [];
  const log = require('../server/storycraft/log').createLogger((l) => lines.push(l));
  return { lines, log };
}

module.exports = { svg, golden, photo, GOLDEN, geminiResponse, mockFetch, GOOD, captureLogs };
