// Cliente da API Gemini (generateContent, REST). Só análise com saída estruturada; sem ferramentas.
// Referência conferida em https://aistudio.google.com/api-reference/generate-content (2026-12-04).
const { RESPONSE_SCHEMA, parseModelText } = require('./schema');
const { ModelBlocked, ModelTransient, ModelInvalid } = require('./errors');

// B7: filtros explícitos em toda chamada, com o limiar validado em config.js (filtro nunca desligado).
const SAFETY_CATEGORIES = [
  'HARM_CATEGORY_HARASSMENT',
  'HARM_CATEGORY_HATE_SPEECH',
  'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT',
  'HARM_CATEGORY_JAILBREAK',
];
// B7: estes motivos são finais. Não reescrever prompt, trocar modelo nem repetir.
const FINAL_REASONS = new Set([
  'SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT', 'OTHER', 'RECITATION',
  'IMAGE_RECITATION', 'BLOCKLIST', 'SPII', 'PUP_LIMITED_DISABLED',
]);
const SAFETY_ERROR_CODES = /^(safety|jailbreak|prohibited_content|blocklist)$/i;

// O corpo leva só a foto (já sanitizada) e o prompt fixo. Nenhum dado do usuário além dos pixels (B6).
function buildRequest(jpeg, cfg, systemInstruction) {
  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } }] }],
    generationConfig: {
      temperature: cfg.temperature,
      seed: cfg.seed,
      maxOutputTokens: cfg.max_output_tokens,
      candidateCount: 1,
      responseMimeType: 'application/json',
      responseJsonSchema: RESPONSE_SCHEMA,
      thinkingConfig: { thinkingLevel: cfg.thinking_level },
    },
    safetySettings: SAFETY_CATEGORIES.map((category) => ({ category, threshold: cfg.safety_threshold })),
  };
}

const safeToken = (v) => (typeof v === 'string' && /^[\w.:-]{1,64}$/.test(v) ? v : undefined);

// Interpreta a resposta. Lança ModelBlocked / ModelTransient / ModelInvalid.
function interpret(status, bodyText) {
  if (status === 429 || status >= 500) throw new ModelTransient('http_' + status);
  let json;
  try {
    json = JSON.parse(bodyText);
  } catch {
    throw new ModelInvalid('json');
  }
  if (status !== 200) {
    const code = json?.error?.code;
    if (typeof code === 'string' && SAFETY_ERROR_CODES.test(code)) throw Object.assign(new ModelBlocked('error_code'), { blockReason: code.toUpperCase() });
    if (json?.error?.status === 'RESOURCE_EXHAUSTED') throw new ModelTransient('quota');
    throw new ModelInvalid('http_' + status);
  }
  const blockReason = json?.promptFeedback?.blockReason;
  if (blockReason) throw Object.assign(new ModelBlocked('prompt'), { blockReason: safeToken(blockReason) || 'UNKNOWN' });
  const cand = Array.isArray(json?.candidates) ? json.candidates[0] : null;
  if (!cand) throw new ModelInvalid('no_candidate');
  const finishReason = safeToken(cand.finishReason) || 'UNKNOWN';
  if (FINAL_REASONS.has(finishReason)) throw Object.assign(new ModelBlocked('finish'), { finishReason });
  if (finishReason !== 'STOP') throw Object.assign(new ModelInvalid('finish'), { finishReason });
  const parts = Array.isArray(cand.content?.parts) ? cand.content.parts : [];
  const text = parts.filter((p) => typeof p?.text === 'string' && !p.thought).map((p) => p.text).join('');
  const analysis = parseModelText(text);
  if (!analysis) throw Object.assign(new ModelInvalid('schema'), { finishReason });
  return { analysis, finishReason, modelVersion: safeToken(json.modelVersion) };
}

async function readLimited(res, max) {
  const len = Number(res.headers?.get?.('content-length') || 0);
  if (len > max) throw new ModelInvalid('too_large');
  const text = await res.text();
  if (text.length > max) throw new ModelInvalid('too_large');
  return text;
}

// Uma chamada. A chave vai no header (nunca na URL, para não aparecer em logs de proxy/erros).
async function callOnce({ jpeg, cfg, systemInstruction, apiKey, fetchImpl, maxResponseBytes }) {
  const url = `${cfg.api_base}/models/${encodeURIComponent(cfg.model)}:generateContent`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildRequest(jpeg, cfg, systemInstruction)),
      signal: AbortSignal.timeout(cfg.timeout_ms),
    });
  } catch {
    throw new ModelTransient('network'); // timeout ou falha de rede; detalhes descartados
  }
  return interpret(res.status, await readLimited(res, maxResponseBytes));
}

// B8: nova tentativa só em 429/5xx/timeout, com backoff exponencial, no máximo 2 tentativas.
async function analyze(opts) {
  const { attempts = 2, backoffMs = 500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = opts;
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return { ...(await callOnce(opts)), attempts: i + 1 };
    } catch (err) {
      if (!(err instanceof ModelTransient)) throw Object.assign(err, { attempts: i + 1 });
      last = err;
      if (i + 1 < attempts) await sleep(backoffMs * 2 ** i);
    }
  }
  throw Object.assign(last, { attempts });
}

module.exports = { analyze, buildRequest, interpret, SAFETY_CATEGORIES, FINAL_REASONS };
