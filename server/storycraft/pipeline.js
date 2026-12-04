// Pipeline do StoryCraft (AGENTS.md B1): validar -> sanitizar -> analisar (Gemini, JSON) ->
// validar JSON -> compor em código -> verificar (B5) -> entregar ou falhar de forma limpa (B8).
const crypto = require('crypto');
const sharp = require('sharp');
const { validateUpload } = require('./upload');
const { sanitize } = require('./sanitize');
const { analyze } = require('./gemini');
const { compose } = require('./compose');
const { verifyOutput } = require('./verify');
const { validateAnalysis, PALETTE } = require('./schema');
const { loadModelConfig, loadPrompt, loadLimits } = require('./config');
const { createLimiter, createBudget, createSemaphore } = require('./limits');
const { createLogger } = require('./log');
const { StoryError, userError, ModelBlocked, ModelTransient } = require('./errors');

// Cor da paleta fechada mais próxima de um RGB.
function nearestPalette([r, g, b], exclude) {
  let best = null, bestD = Infinity;
  for (const [name, hex] of Object.entries(PALETTE)) {
    if (name === exclude) continue;
    const n = parseInt(hex.slice(1), 16);
    const d = (r - ((n >> 16) & 255)) ** 2 + (g - ((n >> 8) & 255)) ** 2 + (b - (n & 255)) ** 2;
    if (d < bestD) [best, bestD] = [name, d];
  }
  return best;
}

// Análise determinística (sem IA): usada no modo degradado e quando o modelo falha.
// scene "other" + foco central: a foto entra inteira, sem corte.
async function fallbackAnalysis(photo) {
  const { dominant, channels } = await sharp(photo).stats();
  const lum = 0.2126 * channels[0].mean + 0.7152 * channels[1].mean + 0.0722 * channels[2].mean;
  const brightness = lum < 80 ? 'dark' : lum > 180 ? 'bright' : 'normal';
  const first = nearestPalette([dominant.r, dominant.g, dominant.b]);
  const second = nearestPalette([255 - dominant.r, 255 - dominant.g, 255 - dominant.b], first);
  return { focus_x: 0.5, focus_y: 0.5, scene: 'other', palette: [first, second], style: 'blur', brightness };
}

function parseClientAnalysis(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 1000) return null;
  try {
    return validateAnalysis(JSON.parse(raw));
  } catch {
    return null;
  }
}

function createStoryCraft(opts = {}) {
  const env = opts.env || process.env;
  const cfg = opts.modelConfig || loadModelConfig();
  const systemInstruction = loadPrompt(cfg.prompt);
  const limits = { ...loadLimits(env), ...(opts.limits || {}) };
  const log = opts.log || createLogger();
  const fetchImpl = opts.fetchImpl || fetch;
  const apiKey = env.GEMINI_API_KEY || '';
  const genLimiter = createLimiter({ perHour: limits.perIpPerHour, now: opts.now });
  const regenLimiter = createLimiter({ perHour: limits.regenPerIpPerHour, now: opts.now });
  const budget = createBudget({ dailyCap: limits.dailyAiCap, log, now: opts.now });
  const aiSlots = createSemaphore(limits.maxConcurrent);
  const jobSlots = createSemaphore(limits.maxConcurrent * 2);

  async function runModel(photo, base) {
    if (!apiKey) return { analysis: null, reason: 'no_key' };
    if (!budget.tryConsume()) return { analysis: null, reason: 'budget' };
    const release = aiSlots.tryAcquire();
    if (!release) return { analysis: null, reason: 'concurrency' };
    const t0 = Date.now();
    try {
      const r = await analyze({ jpeg: photo, cfg, systemInstruction, apiKey, fetchImpl, maxResponseBytes: limits.maxResponseBytes, sleep: opts.sleep, backoffMs: opts.backoffMs });
      Object.assign(base, { modelVersion: r.modelVersion, finishReason: r.finishReason, attempts: r.attempts, latencyMs: Date.now() - t0 });
      return { analysis: r.analysis };
    } catch (err) {
      Object.assign(base, { finishReason: err.finishReason, blockReason: err.blockReason, attempts: err.attempts, latencyMs: Date.now() - t0 });
      if (err instanceof ModelBlocked) throw err; // B7: final
      return { analysis: null, reason: err instanceof ModelTransient ? 'transient' : 'invalid' };
    } finally {
      release();
    }
  }

  // input: { buffer, ip, consent, analysis (string JSON, só no "gerar novamente"), variant }
  async function generate(input) {
    const reqId = crypto.randomUUID();
    const base = { reqId, model: cfg.model };
    const release = jobSlots.tryAcquire();
    if (!release) throw userError('busy', 503);
    try {
      if (input.consent !== true) throw userError('consent');
      const declared = validateUpload(input.buffer);
      const clean = await sanitize(input.buffer, declared);
      base.sha256 = clean.inputSha256;
      const variant = Number.isInteger(input.variant) && input.variant >= 0 && input.variant < 1000 ? input.variant : 0;

      let analysis = null, source, reason;
      const regen = typeof input.analysis === 'string' && input.analysis.length > 0;
      if (regen) {
        if (!regenLimiter.take(input.ip || '?')) throw userError('rate', 429);
        analysis = parseClientAnalysis(input.analysis); // dado do cliente: validado de novo, nunca corrigido
        source = analysis ? 'regen' : 'fallback';
        if (!analysis) reason = 'invalid_client_analysis';
      } else {
        if (!genLimiter.take(input.ip || '?')) throw userError('rate', 429);
        const r = await runModel(clean.analysis, base);
        analysis = r.analysis;
        source = analysis ? 'ai' : 'fallback';
        reason = r.reason;
      }
      if (!analysis) analysis = await fallbackAnalysis(clean.full);

      const size = { width: clean.width, height: clean.height };
      let out = await compose(clean.full, size, analysis, variant);
      let v = await verifyOutput(out);
      if (!v.ok) {
        // B8: reprovado na verificação -> composição determinística simples; se falhar de novo, erro limpo.
        analysis = { ...(await fallbackAnalysis(clean.full)), style: 'solid' };
        out = await compose(clean.full, size, analysis, 0);
        v = await verifyOutput(out);
        source = 'fallback';
        reason = 'verify_failed';
        if (!v.ok) {
          log({ ...base, event: 'story', outcome: 'rejected', checks: v.checks, similarity: v.similarity });
          throw userError('internal', 500);
        }
      }
      log({ ...base, event: 'story', outcome: 'delivered', source, reason, style: out.style, checks: v.checks, similarity: v.similarity });
      return { jpeg: out.jpeg, analysis, style: out.style, source, variant };
    } catch (err) {
      if (err instanceof ModelBlocked) {
        log({ ...base, event: 'story', outcome: 'blocked' });
        throw userError('blocked', 422);
      }
      if (err instanceof StoryError) {
        if (!base.sha256) log({ ...base, event: 'story', outcome: 'rejected_input', reason: err.code });
        throw err;
      }
      log({ ...base, event: 'story', outcome: 'error', reason: 'internal' });
      throw userError('internal', 500);
    } finally {
      release();
    }
  }

  return { generate, budget, config: cfg };
}

module.exports = { createStoryCraft, fallbackAnalysis };
