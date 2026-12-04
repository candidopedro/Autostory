// B1.3/B1.4/B4: o modelo só escolhe valores de listas fechadas; o código valida tudo e recusa
// (não corrige) qualquer saída fora do schema.

const SCENES = ['portrait', 'group', 'landscape', 'object', 'food', 'pet', 'other'];
const STYLES = ['blur', 'gradient', 'frame', 'solid'];
const BRIGHTNESS = ['dark', 'normal', 'bright'];
// Paleta fechada: o modelo escolhe o nome, o código define a cor.
const PALETTE = {
  black: '#111111', charcoal: '#2b2d33', white: '#f7f7f5', cream: '#f3e9d2', beige: '#d9c7a7',
  brown: '#6b4a32', red: '#c2333d', coral: '#f0745e', orange: '#ee8a2b', gold: '#d6a630',
  yellow: '#f2d544', olive: '#7a7d3a', green: '#2f8f5b', teal: '#1f8a8a', sky: '#5bb3e6',
  blue: '#2f5fbf', navy: '#1b2a4a', purple: '#6c4bbf', lilac: '#b9a3e3', pink: '#e98bb4',
  magenta: '#b3307f', gray: '#8a8d93',
};
const PALETTE_NAMES = Object.keys(PALETTE);

const KEYS = ['focus_x', 'focus_y', 'scene', 'palette', 'style', 'brightness'];

// Enviado como generationConfig.responseJsonSchema.
const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    focus_x: { type: 'number', minimum: 0, maximum: 1 },
    focus_y: { type: 'number', minimum: 0, maximum: 1 },
    scene: { type: 'string', enum: SCENES },
    palette: { type: 'array', items: { type: 'string', enum: PALETTE_NAMES }, minItems: 2, maxItems: 2 },
    style: { type: 'string', enum: STYLES },
    brightness: { type: 'string', enum: BRIGHTNESS },
  },
  required: KEYS,
  additionalProperties: false,
};

const isUnit = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;

// Retorna uma cópia normalizada ou null. Nunca tenta consertar a entrada.
function validateAnalysis(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const keys = Object.keys(obj);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return null;
  if (!isUnit(obj.focus_x) || !isUnit(obj.focus_y)) return null;
  if (!SCENES.includes(obj.scene) || !STYLES.includes(obj.style) || !BRIGHTNESS.includes(obj.brightness)) return null;
  if (!Array.isArray(obj.palette) || obj.palette.length !== 2 || !obj.palette.every((c) => PALETTE_NAMES.includes(c))) return null;
  return {
    focus_x: obj.focus_x,
    focus_y: obj.focus_y,
    scene: obj.scene,
    palette: [obj.palette[0], obj.palette[1]],
    style: obj.style,
    brightness: obj.brightness,
  };
}

// Texto bruto do modelo -> análise validada ou null. Menção a "instruções" é tratada como falha (B4).
function parseModelText(text) {
  if (typeof text !== 'string' || text.length > 2000) return null;
  if (/instru|instruct/i.test(text)) return null;
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  return validateAnalysis(obj);
}

module.exports = { RESPONSE_SCHEMA, PALETTE, PALETTE_NAMES, SCENES, STYLES, BRIGHTNESS, validateAnalysis, parseModelText };
