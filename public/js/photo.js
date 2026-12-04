// Ferramenta "Foto → Story": envia a foto ao servidor (pipeline StoryCraft), mostra o preview
// e permite postar (menu de compartilhamento) ou gerar de novo. Também cuida das abas do topo.
(() => {
  const $ = (s) => document.querySelector(s);
  const W = 1080, H = 1920;
  const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX = 10 * 1024 * 1024;

  const st = { file: null, analysis: null, variant: 0, aiAssisted: false, image: null, canvas: null, files: null, filesJob: null };

  function toast(msg, type = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    $('#toasts').append(el);
    setTimeout(() => el.remove(), type === 'error' ? 6000 : 3800);
  }
  function busy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle('loading', on);
    btn.querySelector('.spinner')?.toggleAttribute('hidden', !on);
  }

  // ---------- Abas ----------
  function route() {
    const photo = location.hash === '#foto';
    $('#viewProduct').hidden = photo;
    $('#viewPhoto').hidden = !photo;
    $('#tabProduct').setAttribute('aria-selected', String(!photo));
    $('#tabPhoto').setAttribute('aria-selected', String(photo));
  }
  window.addEventListener('hashchange', route);
  route();

  // ---------- Foto ----------
  function updateGen() {
    $('#photoGenBtn').disabled = !(st.file && $('#photoConsent').checked);
  }

  function pickFile(file) {
    if (!file) return;
    if (!TYPES.includes(file.type)) return toast('Envie uma foto JPEG, PNG ou WebP.', 'error');
    if (file.size > MAX) return toast('A foto passa de 10 MB. Envie uma versão menor.', 'error');
    st.file = file;
    st.analysis = null;
    st.variant = 0;
    const thumb = $('#photoThumb');
    if (thumb.src) URL.revokeObjectURL(thumb.src);
    thumb.src = URL.createObjectURL(file);
    thumb.hidden = false;
    $('#photoEmpty').hidden = true;
    $('#photoDrop').classList.add('has-file');
    updateGen();
  }

  $('#photoInput').addEventListener('change', (e) => pickFile(e.target.files[0]));
  $('#photoConsent').addEventListener('change', updateGen);
  const drop = $('#photoDrop');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    pickFile(e.dataTransfer.files[0]);
  });

  // ---------- Geração ----------
  async function generate(regen) {
    if (!st.file || !$('#photoConsent').checked) return;
    const btn = regen ? $('#photoRegenBtn') : $('#photoGenBtn');
    busy(btn, true);
    $('#photoPostBtn').disabled = true;
    try {
      const fd = new FormData();
      fd.append('photo', st.file);
      fd.append('consent', '1');
      if (regen && st.analysis) {
        fd.append('analysis', JSON.stringify(st.analysis));
        fd.append('variant', String(st.variant));
      }
      const res = await fetch('/api/story', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.image) throw new Error(data.error || 'Não foi possível gerar o story. Tente de novo.');
      if (!regen) st.aiAssisted = data.source === 'ai';
      st.analysis = data.analysis;
      st.image = await loadImage(data.image);
      draw();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busy(btn, false);
      $('#photoPostBtn').disabled = !st.canvas;
      $('#photoRegenBtn').disabled = !st.analysis;
      updateGen();
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  // Texto do usuário desenhado por código, numa pílula acima da área de resposta do Instagram.
  function drawCaption(ctx, text) {
    if (!text) return;
    ctx.font = '700 58px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxW = W - 160;
    const words = text.split(' ');
    const lines = [];
    let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
    }
    if (line) lines.push(line);
    const lh = 72, padX = 44, padY = 28;
    const boxW = Math.min(W - 80, Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2);
    const boxH = lines.length * lh + padY * 2;
    const x = (W - boxW) / 2, y = H - 400 - boxH;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 36);
    ctx.fill();
    ctx.fillStyle = '#16121f';
    lines.forEach((l, i) => ctx.fillText(l, W / 2, y + padY + lh / 2 + i * lh, maxW));
  }

  function draw() {
    if (!st.image) return;
    const box = $('#photoPreview');
    let canvas = box.querySelector('canvas');
    if (!canvas) {
      box.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'story';
      canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      wrap.append(canvas);
      box.append(wrap);
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(st.image, 0, 0, W, H);
    drawCaption(ctx, StoryText.sanitizeCaption($('#photoCaption').value));
    st.canvas = canvas;
    $('#photoInfo').textContent = st.aiAssisted
      ? 'Enquadramento e cores sugeridos pela Google Gemini. A foto não foi alterada.'
      : 'Montado automaticamente a partir da sua foto.';
    $('#photoPostBtn').disabled = false;
    prepare();
  }

  // Prepara o arquivo antes do clique, para o menu de compartilhamento abrir dentro do gesto do usuário.
  function prepare() {
    const canvas = st.canvas;
    const job = new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92)).then((b) => Share.toFiles([b], 'story'));
    st.filesJob = job;
    st.files = null;
    job.then((f) => { if (st.filesJob === job) st.files = f; });
  }

  let captionTimer;
  $('#photoCaption').addEventListener('input', () => {
    clearTimeout(captionTimer);
    captionTimer = setTimeout(draw, 120);
  });

  $('#photoGenBtn').addEventListener('click', () => generate(false));
  $('#photoRegenBtn').addEventListener('click', () => {
    st.variant++;
    generate(true);
  });
  $('#photoPostBtn').addEventListener('click', async () => {
    if (!st.canvas) return;
    const files = st.files || (await st.filesJob);
    const r = await Share.share(files, { title: 'Story' });
    if (r === 'shared') toast('Pronto! Termine a postagem no app escolhido.', 'success');
  });
})();
