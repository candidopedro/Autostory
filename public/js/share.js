// Menu de compartilhamento: usa o menu nativo do sistema (Web Share API com arquivos), onde o
// usuário escolhe o app (Instagram, WhatsApp, Facebook, TikTok...) sem fazer login aqui.
// Sem suporte (ex.: desktop), abre um diálogo para baixar ou copiar a imagem.
(() => {
  const $ = (s) => document.querySelector(s);
  let current = [];
  let urls = [];

  const canShareFiles = (files) => {
    try {
      return !!(navigator.canShare && navigator.canShare({ files }));
    } catch {
      return false;
    }
  };

  async function toPng(blob) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    return new Promise((r) => c.toBlob(r, 'image/png'));
  }

  function download(file) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function openDialog(files) {
    current = files;
    urls.forEach(URL.revokeObjectURL);
    urls = files.map((f) => URL.createObjectURL(f));
    const many = files.length > 1;
    $('#shareThumbs').innerHTML = '';
    urls.forEach((u) => {
      const img = document.createElement('img');
      img.src = u;
      img.alt = '';
      $('#shareThumbs').append(img);
    });
    $('#shareDownload .lbl').textContent = many ? `Baixar ${files.length} imagens` : 'Baixar imagem';
    $('#shareCopy').hidden = many || !(navigator.clipboard && window.ClipboardItem);
    $('#shareDialog').showModal();
  }

  $('#shareDownload')?.addEventListener('click', () => {
    current.forEach((f, i) => setTimeout(() => download(f), i * 350));
  });
  $('#shareCopy')?.addEventListener('click', async () => {
    try {
      const png = await toPng(current[0]);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      $('#shareCopy .lbl').textContent = 'Imagem copiada!';
      setTimeout(() => ($('#shareCopy .lbl').textContent = 'Copiar imagem'), 2500);
    } catch {
      $('#shareCopy .lbl').textContent = 'Não foi possível copiar';
    }
  });
  $('#shareDialog')?.addEventListener('close', () => {
    urls.forEach(URL.revokeObjectURL);
    urls = [];
  });

  // files: File[] (JPEG 1080x1920). Retorna 'shared' | 'cancelled' | 'dialog'.
  async function share(files, { title = 'Story' } = {}) {
    if (canShareFiles(files)) {
      try {
        await navigator.share({ files, title });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
        // NotAllowedError (sem gesto do usuário) ou falha do sistema: cai no diálogo
      }
    }
    openDialog(files);
    return 'dialog';
  }

  const toFiles = (blobs, prefix = 'story') =>
    blobs.map((b, i) => new File([b], `${prefix}-${Date.now()}-${i + 1}.jpg`, { type: 'image/jpeg' }));

  window.Share = { share, toFiles, canShareFiles };
})();
