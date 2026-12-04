// Autostory tool v1.1.0 — servidor
require('./env');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { extractProduct } = require('./extract');
const { createStoryCraft } = require('./storycraft/pipeline');
const { StoryError, userError } = require('./storycraft/errors');
const { MAX_BYTES } = require('./storycraft/upload');

const PORT = Number(process.env.PORT || 3000);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  });

// ---------------- Extração ----------------
app.post(
  '/api/extract',
  wrap(async (req, res) => {
    const { url } = req.body || {};
    if (!url) return res.status(400).json({ error: 'Informe o link do produto.' });
    res.json(await extractProduct(url));
  })
);

// Proxy de imagens: o canvas precisa de imagens com CORS liberado.
// Restrito aos CDNs das lojas para não virar um proxy aberto.
const IMAGE_HOSTS = [
  /(^|\.)mlstatic\.com$/,
  /(^|\.)media-amazon\.com$/,
  /(^|\.)ssl-images-amazon\.com$/,
  /(^|\.)images-amazon\.com$/,
  /(^|\.)olx\.com\.br$/,
  /(^|\.)olxcdn\.com$/,
  /(^|\.)susercontent\.com$/,
  /(^|\.)shopee\.com\.br$/,
  /(^|\.)shopeemobile\.com$/,
];
app.get(
  '/api/image',
  wrap(async (req, res) => {
    let target;
    try {
      target = new URL(String(req.query.url || ''));
    } catch {
      return res.status(400).end();
    }
    if (target.protocol !== 'https:' || !IMAGE_HOSTS.some((re) => re.test(target.hostname))) return res.status(403).end();
    const upstream = await fetch(target.href, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36' },
      signal: AbortSignal.timeout(15000),
    });
    const type = upstream.headers.get('content-type') || '';
    if (!upstream.ok || !type.startsWith('image/')) return res.status(502).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) return res.status(413).end();
    res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' }).send(buf);
  })
);

// ---------------- StoryCraft: Foto -> Story (AGENTS.md) ----------------
const storycraft = createStoryCraft();
const photoUpload = multer({
  storage: multer.memoryStorage(), // nada é gravado em disco (B6: retenção mínima)
  limits: { fileSize: MAX_BYTES, files: 1, fields: 4, fieldSize: 2048, parts: 6 },
});

app.post('/api/story', (req, res) => {
  photoUpload.single('photo')(req, res, async (uploadErr) => {
    try {
      if (uploadErr) throw userError(uploadErr.code === 'LIMIT_FILE_SIZE' ? 'size' : 'type', 400);
      if (!req.file) throw userError('type');
      const variant = Number.parseInt(req.body?.variant, 10);
      const out = await storycraft.generate({
        buffer: req.file.buffer,
        ip: req.ip,
        consent: req.body?.consent === '1',
        analysis: req.body?.analysis || '',
        variant: Number.isFinite(variant) ? variant : 0,
      });
      res.set('Cache-Control', 'no-store').json({
        image: 'data:image/jpeg;base64,' + out.jpeg.toString('base64'),
        analysis: out.analysis,
        style: out.style,
        source: out.source,
        variant: out.variant,
      });
    } catch (err) {
      // B8: só a mensagem pública; nunca prompt, chave, modelo ou resposta do modelo.
      const e = err instanceof StoryError ? err : userError('internal', 500);
      res.status(e.status).set('Cache-Control', 'no-store').json({ error: e.publicMessage });
    }
  });
});

if (require.main === module) app.listen(PORT, () => console.log(`Autostory rodando em http://localhost:${PORT}`));

module.exports = app;
