// Ponte para o robô em Python (scraper/): Mercado Livre, OLX e Shopee passam por ele.
const path = require('path');
const { execFile } = require('child_process');

const SCRAPER_DIR = path.join(__dirname, '..', 'scraper');
const PY_STORES = new Set(['mercadolivre', 'olx', 'shopee']);
const TIMEOUT_MS = 45000;

function pythonBin() {
  return process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
}

// O processo filho recebe só o necessário: nada de GEMINI_API_KEY nem outras variáveis do servidor.
function childEnv() {
  const keep = ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'VIRTUAL_ENV', 'ML_CLIENT_ID', 'ML_CLIENT_SECRET', 'ML_ACCESS_TOKEN', 'HTTPS_PROXY', 'https_proxy', 'REQUESTS_CA_BUNDLE', 'SSL_CERT_FILE'];
  const env = { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function runScraper(url) {
  return new Promise((resolve, reject) => {
    // URL como argumento separado (execFile, sem shell) e depois de "--": não vira comando nem opção.
    execFile(
      pythonBin(),
      ['-m', 'autostory_scraper', '--', url],
      { cwd: SCRAPER_DIR, env: childEnv(), timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        const line = String(stdout || '').trim().split('\n').pop();
        try {
          return resolve(JSON.parse(line));
        } catch {
          const e = new Error('O robô de fotos não está disponível. Adicione as fotos do dispositivo.');
          e.status = 503;
          e.cause = err;
          reject(e);
        }
      }
    );
  });
}

module.exports = { runScraper, PY_STORES, pythonBin };
