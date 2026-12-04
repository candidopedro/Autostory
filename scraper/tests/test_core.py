"""Testes offline do robô. HTML e imagens são sintéticos (AGENTS.md A11); nada vai à rede."""

import io
import os
import unittest

from PIL import Image

from autostory_scraper import core
from autostory_scraper.core import (
    Fetcher,
    ScraperError,
    detect_store,
    download_image,
    extract_main_image,
    find_main_image,
    make_story,
)


def synthetic_jpeg(w=800, h=600, color=(200, 40, 40)) -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (w, h), color).save(b, "JPEG")
    return b.getvalue()


class FakeResp:
    def __init__(self, status=200, body=b"", headers=None):
        self.status_code = status
        self._body = body
        self.headers = headers or {}
        self.is_redirect = status in (301, 302, 303, 307, 308)

    def iter_content(self, n):
        for i in range(0, len(self._body), n):
            yield self._body[i : i + n]

    def close(self):
        pass

    @property
    def content(self):
        return self._content

    @property
    def text(self):
        return self._content.decode("utf-8")

    def json(self):
        import json

        return json.loads(self._content)


class FakeSession:
    """Mapa url -> (status, corpo, headers) ou função(ua) -> FakeResp."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def get(self, url, headers=None, **kw):
        self.calls.append((url, (headers or {}).get("User-Agent", "")))
        r = self.routes.get(url)
        if r is None:
            return FakeResp(404, b"")
        if callable(r):
            return r(headers or {})
        status, body, hdrs = (r + (None,))[:3] if len(r) == 2 else r
        return FakeResp(status, body if isinstance(body, bytes) else body.encode(), hdrs)


ML_HTML = """<html><head><meta property="og:image" content="https://http2.mlstatic.com/D_999999-MLB111_012025-O.webp"></head>
<body><div class="ui-pdp-gallery"><figure class="ui-pdp-gallery__figure">
<img class="ui-pdp-image ui-pdp-gallery__figure__image" src="https://http2.mlstatic.com/D_NQ_NP_812345-MLB7654321_022025-O.webp"
 data-zoom="https://http2.mlstatic.com/D_NQ_NP_2X_812345-MLB7654321_022025-F.webp"></figure>
<figure class="ui-pdp-gallery__figure"><img class="ui-pdp-image ui-pdp-gallery__figure__image" data-zoom="https://http2.mlstatic.com/D_NQ_NP_2X_000001-MLB0000001_022025-F.webp"></figure>
</div></body></html>"""

OLX_HTML = """<html><head><meta property="og:image" content="https://img.olx.com.br/images/00/og.jpg"></head><body>
<picture class="advc-gallery__image-wrap"><source srcset="https://img.olx.com.br/thumbs500x360/12/123456789.webp 1x" type="image/webp">
<img src="https://img.olx.com.br/thumbs500x360/12/123456789.jpg"></picture>
<picture class="advc-gallery__image-wrap"><img src="https://img.olx.com.br/thumbs500x360/12/segunda.jpg"></picture>
</body></html>"""

SHOPEE_SPA = "<html><head><title>Shopee</title></head><body><div id=main></div></body></html>"
SHOPEE_PREVIEW = """<html><head><meta property="og:image" content="https://down-br.img.susercontent.com/file/br-11134207-7r98o-abcdefghij_tn"></head></html>"""


class DetectStore(unittest.TestCase):
    def test_lojas(self):
        self.assertEqual(detect_store("https://produto.mercadolivre.com.br/MLB-1-x"), "mercadolivre")
        self.assertEqual(detect_store("https://meli.la/abc"), "mercadolivre")
        self.assertEqual(detect_store("https://sp.olx.com.br/a/b-1"), "olx")
        self.assertEqual(detect_store("https://shopee.com.br/x-i.1.2"), "shopee")
        self.assertIsNone(detect_store("https://www.amazon.com.br/dp/X"))
        # Domínio parecido não engana o detector.
        self.assertIsNone(detect_store("https://olx.com.br.evil.example/x"))
        self.assertIsNone(detect_store("https://notshopee.com.br/x"))


class FindMainImage(unittest.TestCase):
    def test_mercadolivre_primeira_da_galeria_em_alta(self):
        u, how = find_main_image(ML_HTML, "mercadolivre", "https://produto.mercadolivre.com.br/MLB-1")
        self.assertEqual(u, "https://http2.mlstatic.com/D_NQ_NP_2X_812345-MLB7654321_022025-F.jpg")
        self.assertEqual(how, "galeria")

    def test_olx_primeira_picture_original(self):
        u, how = find_main_image(OLX_HTML, "olx", "https://sp.olx.com.br/x")
        self.assertEqual(u, "https://img.olx.com.br/images/12/123456789.webp")
        self.assertEqual(how, "galeria")

    def test_shopee_og_sem_miniatura(self):
        u, how = find_main_image(SHOPEE_PREVIEW, "shopee", "https://shopee.com.br/x-i.1.2")
        self.assertEqual(u, "https://down-br.img.susercontent.com/file/br-11134207-7r98o-abcdefghij")
        self.assertEqual(how, "og_image")

    def test_shopee_json_image(self):
        html = '<script>{"item":{"image":"br-11134207-7r98o-lzxk1abcdefg12","name":"x"}}</script>'
        u, how = find_main_image(html, "shopee", "https://shopee.com.br/x-i.1.2")
        self.assertEqual(u, "https://down-br.img.susercontent.com/file/br-11134207-7r98o-lzxk1abcdefg12")

    def test_jsonld_quando_nao_ha_galeria(self):
        html = '<script type="application/ld+json">{"@type":"Product","image":["https://http2.mlstatic.com/D_123-MLB45_012025-O.jpg"]}</script>'
        u, how = find_main_image(html, "mercadolivre", "https://www.mercadolivre.com.br/x")
        self.assertEqual(how, "json_ld")
        self.assertTrue(u.endswith("D_NQ_NP_2X_123-MLB45_012025-F.jpg"))

    def test_sem_imagem(self):
        self.assertEqual(find_main_image("<html></html>", "olx", "https://www.olx.com.br/"), (None, None))


class FakeTokenSession(FakeSession):
    def __init__(self, routes, token_status=200):
        super().__init__(routes)
        self.token_status = token_status
        self.posts = []

    def post(self, url, data=None, **kw):
        self.posts.append((url, data))
        body = b'{"access_token":"APP_USR-tok","expires_in":21600}' if self.token_status == 200 else b'{"error":"invalid_client"}'
        r = FakeResp(self.token_status, body)
        r._content = body
        return r


ML_ITEM_JSON = '{"title":"Fone X","price":89.9,"pictures":[{"secure_url":"https://http2.mlstatic.com/D_777-MLB4079846257_012025-O.jpg"}]}'


class Extract(unittest.TestCase):
    def setUp(self):
        core._token_cache.clear()
        self.env = dict(os.environ)
        for k in ("ML_ACCESS_TOKEN", "ML_CLIENT_ID", "ML_CLIENT_SECRET"):
            os.environ.pop(k, None)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.env)

    def creds(self):
        os.environ["ML_CLIENT_ID"] = "123"
        os.environ["ML_CLIENT_SECRET"] = "segredo-de-teste"

    def test_ml_pela_api_oficial(self):
        self.creds()
        url = "https://produto.mercadolivre.com.br/MLB-4079846257-fone-_JM"
        api = "https://api.mercadolibre.com/items/MLB4079846257"
        sess = FakeTokenSession({api: (200, ML_ITEM_JSON)})
        res = extract_main_image(url, Fetcher(sess))
        self.assertEqual(res.method, "api/items")
        self.assertEqual(res.image_url, "https://http2.mlstatic.com/D_NQ_NP_2X_777-MLB4079846257_012025-F.jpg")
        self.assertEqual((res.title, res.price), ("Fone X", "89.90"))
        self.assertEqual(sess.posts[0][1]["grant_type"], "client_credentials")
        # Não lê a página do anúncio (o site bloqueia robôs); só a API.
        self.assertEqual([c[0] for c in sess.calls], [api])

    def test_ml_token_em_cache(self):
        self.creds()
        api = "https://api.mercadolibre.com/items/MLB4079846257"
        sess = FakeTokenSession({api: (200, ML_ITEM_JSON)})
        for _ in range(3):
            extract_main_image("https://produto.mercadolivre.com.br/MLB-4079846257-x", Fetcher(sess))
        self.assertEqual(len(sess.posts), 1)

    def test_ml_produto_de_catalogo_e_item_escolhido(self):
        self.assertEqual(core.ml_ids("https://www.mercadolivre.com.br/fone/p/MLB123456789"), ("products", "MLB123456789"))
        self.assertEqual(
            core.ml_ids("https://www.mercadolivre.com.br/fone/p/MLB123456789?pdp_filters=item_id%3AMLB5551234567"),
            ("items", "MLB5551234567"),
        )
        go = "https://www.mercadolivre.com.br/gz/account-verification?go=https%3A%2F%2Fproduto.mercadolivre.com.br%2FMLB-4079846257-x"
        self.assertEqual(core.ml_ids(go), ("items", "MLB4079846257"))

    def test_ml_link_curto_resolvido_pelo_redirect(self):
        self.creds()
        short = "https://meli.la/abc"
        verif = "https://www.mercadolivre.com.br/gz/account-verification?go=https%3A%2F%2Fproduto.mercadolivre.com.br%2FMLB-4079846257-x"
        api = "https://api.mercadolibre.com/items/MLB4079846257"
        sess = FakeTokenSession({short: (301, "", {"Location": verif}), verif: (200, "login"), api: (200, ML_ITEM_JSON)})
        res = extract_main_image(short, Fetcher(sess))
        self.assertEqual(res.method, "api/items")

    def test_ml_sem_credenciais_vai_para_manual(self):
        with self.assertRaises(ScraperError) as cm:
            extract_main_image("https://produto.mercadolivre.com.br/MLB-4079846257-x", Fetcher(FakeTokenSession({})))
        self.assertEqual(cm.exception.code, "manual")

    def test_ml_credencial_recusada_nao_vaza_segredo(self):
        self.creds()
        sess = FakeTokenSession({}, token_status=400)
        with self.assertRaises(ScraperError) as cm:
            extract_main_image("https://produto.mercadolivre.com.br/MLB-4079846257-x", Fetcher(sess))
        self.assertNotIn("segredo-de-teste", str(cm.exception))
        self.assertEqual(cm.exception.code, "manual")
        self.assertNotIn("segredo-de-teste", " ".join(cm.exception.tried))

    def test_ml_api_403_vai_para_manual(self):
        self.creds()
        api = "https://api.mercadolibre.com/items/MLB4079846257"
        sess = FakeTokenSession({api: (403, '{"message":"forbidden"}')})
        with self.assertRaises(ScraperError) as cm:
            extract_main_image("https://produto.mercadolivre.com.br/MLB-4079846257-x", Fetcher(sess))
        self.assertEqual(cm.exception.code, "manual")
        self.assertIn("api: ml_auth", cm.exception.tried)

    def test_olx_pelo_html(self):
        url = "https://sp.olx.com.br/x-1"
        res = extract_main_image(url, Fetcher(FakeSession({url: (200, OLX_HTML)})))
        self.assertEqual(res.method, "html/galeria")

    def test_bloqueio_vai_para_manual_sem_insistir(self):
        url = "https://sp.olx.com.br/x-1"
        sess = FakeSession({url: (403, "Attention Required! | Cloudflare")})
        with self.assertRaises(ScraperError) as cm:
            extract_main_image(url, Fetcher(sess))
        self.assertEqual(cm.exception.code, "manual")
        self.assertEqual(len(sess.calls), 1)  # uma leitura só, sem trocar de identidade

    def test_shopee_casca_javascript_vai_para_manual(self):
        url = "https://shopee.com.br/Produto-i.1.2"
        with self.assertRaises(ScraperError) as cm:
            extract_main_image(url, Fetcher(FakeSession({url: (200, SHOPEE_SPA)})))
        self.assertEqual(cm.exception.code, "manual")

    def test_redirect_para_fora_das_lojas_e_recusado(self):
        url = "https://sp.olx.com.br/abc"
        sess = FakeSession({url: (302, "", {"Location": "https://169.254.169.254/latest/meta-data"})})
        with self.assertRaises(ScraperError) as cm:
            Fetcher(sess).get(url)
        self.assertEqual(cm.exception.code, "dominio")
        self.assertEqual(len(sess.calls), 1)

    def test_loja_nao_suportada(self):
        with self.assertRaises(ScraperError):
            extract_main_image("https://www.amazon.com.br/dp/X", Fetcher(FakeSession({})))


class Download(unittest.TestCase):
    IMG = "https://http2.mlstatic.com/D_NQ_NP_2X_1-MLB1_012025-F.jpg"

    def test_baixa_e_valida(self):
        data, info = download_image(self.IMG, Fetcher(FakeSession({self.IMG: (200, synthetic_jpeg())})))
        self.assertEqual((info["width"], info["height"], info["format"]), (800, 600, "JPEG"))

    def test_host_fora_do_cdn(self):
        with self.assertRaises(ScraperError):
            download_image("https://example.com/a.jpg", Fetcher(FakeSession({})))

    def test_html_no_lugar_da_imagem(self):
        sess = FakeSession({self.IMG: (200, "<html>captcha</html>")})
        with self.assertRaises(ScraperError) as cm:
            download_image(self.IMG, Fetcher(sess))
        self.assertEqual(cm.exception.code, "formato")

    def test_imagem_pequena(self):
        sess = FakeSession({self.IMG: (200, synthetic_jpeg(50, 50))})
        with self.assertRaises(ScraperError) as cm:
            download_image(self.IMG, Fetcher(sess))
        self.assertEqual(cm.exception.code, "pequena")

    def test_png_truncado(self):
        b = io.BytesIO()
        Image.new("RGB", (400, 400), (1, 2, 3)).save(b, "PNG")
        sess = FakeSession({self.IMG: (200, b.getvalue()[:200])})
        with self.assertRaises(ScraperError):
            download_image(self.IMG, Fetcher(sess))

    def test_limite_de_tamanho(self):
        old = core.MAX_IMAGE_BYTES
        core.MAX_IMAGE_BYTES = 1000
        try:
            # O limite é lido na chamada: passa pelo parâmetro padrão de download_image.
            sess = FakeSession({self.IMG: (200, synthetic_jpeg())})
            with self.assertRaises(ScraperError):
                Fetcher(sess).get(self.IMG, hosts_ok=core.is_image_host, max_bytes=core.MAX_IMAGE_BYTES)
        finally:
            core.MAX_IMAGE_BYTES = old


class Story(unittest.TestCase):
    def test_story_1080x1920(self):
        out = make_story(synthetic_jpeg(1200, 900))
        img = Image.open(io.BytesIO(out))
        self.assertEqual(img.size, (1080, 1920))
        self.assertEqual(img.format, "JPEG")
        self.assertFalse(img.info.get("exif"))


if __name__ == "__main__":
    unittest.main()
