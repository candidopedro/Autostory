// Roteamento do campo de produto para o robô em Python (scraper/).
const test = require('node:test');
const assert = require('node:assert/strict');
const pyscraper = require('../server/pyscraper');
const { extractProduct } = require('../server/extract');

const realRun = pyscraper.runScraper;
const realFetch = globalThis.fetch;
test.afterEach(() => {
  pyscraper.runScraper = realRun;
  globalThis.fetch = realFetch;
});

test('links de Mercado Livre, OLX e Shopee vão para o robô', async () => {
  const seen = [];
  pyscraper.runScraper = async (url) => {
    seen.push(url);
    return { ok: true, store: 'olx', url, image: 'https://img.olx.com.br/images/12/1.jpg', title: 'Bike', price: '' };
  };
  globalThis.fetch = async () => assert.fail('não deve ler o HTML pelo Node');
  for (const u of ['https://produto.mercadolivre.com.br/MLB-1234567-x', 'https://meli.la/abc', 'https://sp.olx.com.br/a/b-1', 'https://shopee.com.br/x-i.1.2']) {
    const r = await extractProduct(u);
    assert.deepEqual(r.images, ['https://img.olx.com.br/images/12/1.jpg']);
  }
  assert.equal(seen.length, 4);
});

test('Amazon continua no extrator em Node', async () => {
  pyscraper.runScraper = async () => assert.fail('Amazon não usa o robô');
  globalThis.fetch = async () => ({ url: 'https://www.amazon.com.br/dp/X', status: 200, text: async () => '<html></html>' });
  await assert.rejects(extractProduct('https://www.amazon.com.br/dp/X'), /imagens/);
});

test('falha do robô vira mensagem limpa (e o site oferece o envio manual)', async () => {
  pyscraper.runScraper = async () => ({ ok: false, code: 'manual', status: 422, error: 'Não foi possível pegar a foto desse anúncio automaticamente. Adicione as fotos do dispositivo.' });
  await assert.rejects(extractProduct('https://sp.olx.com.br/a/b-1'), (e) => e.status === 422 && /Adicione as fotos/.test(e.message));
  // Código desconhecido não repassa texto do processo filho ao usuário.
  pyscraper.runScraper = async () => ({ ok: false, code: 'xyz', status: 500, error: 'Traceback ... segredo' });
  await assert.rejects(extractProduct('https://sp.olx.com.br/a/b-1'), (e) => !/segredo|Traceback/.test(e.message));
});

test('robô em Python roda de verdade e recusa loja não suportada sem usar a rede', async () => {
  const r = await realRun('https://example.com/produto');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'loja');
});

test('URL que parece opção não vira argumento do robô', async () => {
  const r = await realRun('--story=/tmp/x');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'loja');
});
