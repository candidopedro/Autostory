// Configuração do StoryCraft: modelo (config/models.toml), prompt versionado (prompts/) e limites (env).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

// B7: limiares aceitos. BLOCK_NONE e OFF desligam o filtro de segurança e por isso não entram na lista.
const ALLOWED_THRESHOLDS = ['BLOCK_LOW_AND_ABOVE', 'BLOCK_MEDIUM_AND_ABOVE'];
// B3: ferramentas do modelo ficam desligadas. Qualquer uma destas chaves na configuração é recusada.
const FORBIDDEN_KEYS = [
  'tools', 'tool_config', 'toolconfig', 'google_search', 'googlesearch', 'grounding', 'code_execution',
  'codeexecution', 'url_context', 'urlcontext', 'function_declarations', 'functiondeclarations', 'function_calling',
];
const THINKING_LEVELS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];

// TOML mínimo: [seções], chave = "texto" | número | true/false, comentários com #.
function parseToml(src) {
  const out = {};
  let cur = out;
  for (const [i, raw] of src.split(/\r?\n/).entries()) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim();
    if (!line) continue;
    const sec = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (sec) {
      cur = out[sec[1]] = {};
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) throw new Error(`models.toml linha ${i + 1}: sintaxe não suportada`);
    const v = kv[2].trim();
    let val;
    if (/^"[^"\\]*"$/.test(v)) val = v.slice(1, -1);
    else if (/^-?\d+(\.\d+)?$/.test(v)) val = Number(v);
    else if (v === 'true' || v === 'false') val = v === 'true';
    else throw new Error(`models.toml linha ${i + 1}: valor não suportado`);
    cur[kv[1]] = val;
  }
  return out;
}

function fail(msg) {
  throw new Error('Configuração inválida do StoryCraft: ' + msg);
}

// Valida a seção [analysis]. Guardas dizem por quê (A9).
function validateModelConfig(a) {
  if (!a || typeof a !== 'object') fail('seção [analysis] ausente');
  for (const k of Object.keys(a)) {
    if (FORBIDDEN_KEYS.includes(k.toLowerCase().replace(/-/g, '_')) || FORBIDDEN_KEYS.includes(k.toLowerCase()))
      fail(`"${k}" não é permitido: ferramentas do modelo ficam desligadas (AGENTS.md B3)`);
  }
  if (typeof a.model !== 'string' || !/^[a-z0-9][a-z0-9.-]{2,63}$/.test(a.model)) fail('model ausente ou inválido');
  for (const k of ['version', 'verified_at', 'source', 'api_base', 'prompt'])
    if (typeof a[k] !== 'string' || !a[k]) fail(`${k} é obrigatório (B9: modelo com versão e fonte verificada)`);
  if (!/^https:\/\/generativelanguage\.googleapis\.com\/v1(beta)?$/.test(a.api_base)) fail('api_base deve ser a API oficial do Gemini');
  if (!/^[a-z0-9.-]+$/.test(a.prompt)) fail('prompt inválido');
  if (typeof a.temperature !== 'number' || a.temperature < 0 || a.temperature > 0.4) fail('temperature deve ficar entre 0 e 0.4 (B3)');
  if (!Number.isInteger(a.seed)) fail('seed fixo é obrigatório (B3)');
  if (!Number.isInteger(a.max_output_tokens) || a.max_output_tokens < 64 || a.max_output_tokens > 1024)
    fail('max_output_tokens deve ficar entre 64 e 1024 (B3: saída limitada)');
  if (!THINKING_LEVELS.includes(a.thinking_level)) fail('thinking_level inválido');
  if (!Number.isInteger(a.timeout_ms) || a.timeout_ms < 1000 || a.timeout_ms > 60000) fail('timeout_ms inválido (B9)');
  if (!ALLOWED_THRESHOLDS.includes(a.safety_threshold))
    fail(`safety_threshold "${a.safety_threshold}" não é permitido; use ${ALLOWED_THRESHOLDS.join(' ou ')} (B7: nunca BLOCK_NONE/OFF)`);
  return Object.freeze({ ...a });
}

function loadModelConfig(file = path.join(ROOT, 'config', 'models.toml')) {
  return validateModelConfig(parseToml(fs.readFileSync(file, 'utf8')).analysis);
}

// B4: system_instruction fixa e versionada, lida do disco, nunca concatenada com texto do usuário.
function loadPrompt(name) {
  if (!/^[a-z0-9.-]+$/.test(name)) fail('nome de prompt inválido');
  return fs.readFileSync(path.join(ROOT, 'prompts', name + '.txt'), 'utf8').trim();
}

const int = (v, d) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Math.floor(Number(v)) : d);

// Limites (B9). Valores podem ser ajustados por variáveis de ambiente.
function loadLimits(env = process.env) {
  return {
    dailyAiCap: int(env.STORY_DAILY_AI_CAP, 300), // chamadas pagas por dia; ao atingir, só modo determinístico
    perIpPerHour: int(env.STORY_PER_IP_PER_HOUR, 20), // gerações (com IA) por IP por hora
    regenPerIpPerHour: int(env.STORY_REGEN_PER_IP_PER_HOUR, 120), // "gerar novamente" (sem IA)
    maxConcurrent: int(env.STORY_MAX_CONCURRENT, 4),
    maxResponseBytes: 256 * 1024, // resposta do Gemini
  };
}

module.exports = {
  parseToml,
  validateModelConfig,
  loadModelConfig,
  loadPrompt,
  loadLimits,
  ALLOWED_THRESHOLDS,
  FORBIDDEN_KEYS,
};
