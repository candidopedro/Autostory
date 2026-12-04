"""Extração da foto principal de anúncios (Mercado Livre, OLX, Shopee).

Fluxo: URL do anúncio -> HTML -> URL da foto principal -> bytes da imagem validados.

Guardas (não remova sem ler o motivo):
- Só aceitamos URLs de anúncio dos domínios das três lojas, e cada redirecionamento é
  conferido de novo. Sem isso o robô viraria um proxy aberto (SSRF).
- Só baixamos imagens dos CDNs das lojas, com limite de tamanho, magic bytes e
  decodificação pelo Pillow com limite de pixels (proteção contra "decompression bomb").
"""

from __future__ import annotations

import io
import json
import re
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional
from urllib.parse import urljoin, urlsplit

import requests
from bs4 import BeautifulSoup
from PIL import Image, ImageFilter, ImageOps

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
# Crawler de preview de links: algumas lojas (Shopee) só entregam as meta tags para ele.
PREVIEW_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"

TIMEOUT = 15
MAX_HTML_BYTES = 5 * 1024 * 1024
MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_REDIRECTS = 5
MIN_SIDE = 200  # foto menor que isso fica ruim num story 1080x1920
MAX_PIXELS = 40_000_000

STORY_W, STORY_H = 1080, 1920

# Domínios de páginas de anúncio aceitos como entrada.
PAGE_HOSTS = {
    "mercadolivre": re.compile(r"(^|\.)(mercadolivre\.com\.br|mercadolibre\.com|meli\.la)$"),
    "olx": re.compile(r"(^|\.)olx\.com\.br$"),
    "shopee": re.compile(r"(^|\.)(shopee\.com\.br|shp\.ee)$"),
}
# CDNs de onde a imagem pode ser baixada (o mesmo conjunto do proxy /api/image do servidor).
IMAGE_HOSTS = [
    re.compile(r"(^|\.)mlstatic\.com$"),
    re.compile(r"(^|\.)olx\.com\.br$"),
    re.compile(r"(^|\.)olxcdn\.com$"),
    re.compile(r"(^|\.)susercontent\.com$"),
    re.compile(r"(^|\.)shopee\.com\.br$"),
    re.compile(r"(^|\.)shopeemobile\.com$"),
]

IMAGE_MAGIC = {
    b"\xff\xd8\xff": "jpeg",
    b"\x89PNG\r\n\x1a\n": "png",
}


class ScraperError(Exception):
    """Erro com mensagem que pode ser mostrada ao usuário."""

    def __init__(self, message: str, code: str = "erro", status: int = 422):
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class Result:
    store: str
    page_url: str
    image_url: str
    method: str
    tried: list = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "store": self.store,
            "url": self.page_url,
            "image": self.image_url,
            "method": self.method,
            "tried": self.tried,
        }


# ---------------------------------------------------------------- utilidades


def detect_store(url_or_host: str) -> Optional[str]:
    host = url_or_host
    if "/" in url_or_host:
        host = urlsplit(url_or_host).hostname or ""
    host = host.lower().rstrip(".")
    for store, rx in PAGE_HOSTS.items():
        if rx.search(host):
            return store
    return None


def is_image_host(url: str) -> bool:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    return parts.scheme == "https" and any(rx.search(host) for rx in IMAGE_HOSTS)


def _decode(s: str) -> str:
    return s.replace("\\u002F", "/").replace("\\u002f", "/").replace("\\/", "/").replace("&amp;", "&").strip()


def _abs(u: Optional[str], base: str) -> Optional[str]:
    if not u:
        return None
    u = _decode(u)
    if u.startswith("data:"):
        return None
    if u.startswith("//"):
        u = "https:" + u
    u = urljoin(base, u)
    if u.startswith("http://"):
        u = "https://" + u[len("http://"):]
    return u if u.startswith("https://") else None


def _best_from_srcset(srcset: Optional[str]) -> Optional[str]:
    if not srcset:
        return None
    best, best_v = None, -1.0
    for part in srcset.split(","):
        bits = part.strip().split()
        if not bits:
            continue
        v = 1.0
        if len(bits) > 1:
            try:
                v = float(bits[1].rstrip("wxWX"))
            except ValueError:
                v = 1.0
        if v > best_v:
            best, best_v = bits[0], v
    return best


def _img_url(tag) -> Optional[str]:
    for attr in ("data-zoom", "data-old-hires"):
        if tag.get(attr):
            return tag.get(attr)
    srcset = _best_from_srcset(tag.get("data-srcset") or tag.get("srcset"))
    if srcset:
        return srcset
    for attr in ("data-src", "data-lazy", "src"):
        if tag.get(attr) and not tag.get(attr).startswith("data:"):
            return tag.get(attr)
    return None


def _first_img_in(soup: BeautifulSoup, selector: str, base: str) -> Optional[str]:
    for el in soup.select(selector):
        nodes = [el] if el.name in ("img", "source") else el.select("img, source")
        for n in nodes:
            u = _abs(_img_url(n), base)
            if u:
                return u
    return None


def _meta(soup: BeautifulSoup, *names: str) -> Optional[str]:
    for name in names:
        tag = soup.find("meta", attrs={"property": name}) or soup.find("meta", attrs={"name": name})
        if tag and tag.get("content"):
            return tag["content"]
    return None


def _jsonld_product_images(soup: BeautifulSoup) -> list:
    out = []
    for s in soup.find_all("script", attrs={"type": "application/ld+json"}):
        try:
            data = json.loads(s.string or s.get_text() or "")
        except (ValueError, TypeError):
            continue
        nodes = data.get("@graph", [data]) if isinstance(data, dict) else data if isinstance(data, list) else []
        for n in nodes:
            if not isinstance(n, dict):
                continue
            types = n.get("@type", "")
            types = ",".join(types) if isinstance(types, list) else str(types)
            if "product" not in types.lower():
                continue
            imgs = n.get("image") or []
            for img in imgs if isinstance(imgs, list) else [imgs]:
                if isinstance(img, dict):
                    img = img.get("url") or img.get("contentUrl")
                if isinstance(img, str):
                    out.append(img)
    return out


# ---------------------------------------------------------------- por loja

ML_ID = re.compile(r"mlstatic\.com/D_(?:N?Q_NP_)?(?:2X_)?(\d+-[A-Z]{3}\d+_\d+)-[A-Z]{1,2}\.(?:webp|jpe?g|png)", re.I)


def ml_hires(u: str) -> str:
    """Versão em alta resolução de uma foto do Mercado Livre (JPEG, que o Pillow e o canvas leem)."""
    m = ML_ID.search(u)
    return f"https://http2.mlstatic.com/D_NQ_NP_2X_{m.group(1)}-F.jpg" if m else u


def _ml_main(soup: BeautifulSoup, html: str, base: str) -> tuple:
    u = _first_img_in(soup, "img.ui-pdp-image.ui-pdp-gallery__figure__image", base) or _first_img_in(
        soup, ".ui-pdp-gallery figure img, figure.ui-pdp-gallery__figure img", base
    )
    if u:
        return ml_hires(u), "galeria"
    return None, None


OLX_THUMB = re.compile(r"/thumbs\d+x\d+/", re.I)


def olx_original(u: str) -> str:
    """Miniatura da OLX (/thumbs500x360/) -> arquivo original (/images/)."""
    return OLX_THUMB.sub("/images/", u)


def _olx_main(soup: BeautifulSoup, html: str, base: str) -> tuple:
    # A primeira <picture class="advc-gallery__image-wrap"> é a foto principal do anúncio.
    u = _first_img_in(soup, "picture.advc-gallery__image-wrap", base) or _first_img_in(
        soup, '[data-testid="ad-gallery"] img, [data-ds-component="DS-Carousel"] img', base
    )
    if u:
        return olx_original(u), "galeria"
    nd = soup.find("script", id="__NEXT_DATA__")
    if nd:
        m = re.search(r'"images"\s*:\s*\[\s*\{[^\]]*?"original"\s*:\s*"([^"]+)"', nd.get_text())
        if m:
            return _abs(m.group(1), base), "next_data"
    return None, None


SHOPEE_HASH = re.compile(r"^[a-z0-9]{2}-[a-z0-9-]{10,}$|^[a-f0-9]{32}$", re.I)
SHOPEE_FILE = re.compile(
    r"(?:down-[a-z]{2}\.img\.susercontent\.com|cf\.shopee\.com\.br)/file/([a-z0-9][a-z0-9_-]+)", re.I
)


def shopee_file(u: str) -> str:
    """Normaliza para o arquivo original no CDN (sem sufixo _tn de miniatura)."""
    m = SHOPEE_FILE.search(_decode(u))
    if not m:
        return u
    fid = re.sub(r"_tn$", "", m.group(1))
    return f"https://down-br.img.susercontent.com/file/{fid}"


def _shopee_main(soup: BeautifulSoup, html: str, base: str) -> tuple:
    # A página é montada por JavaScript: no HTML bruto a foto aparece em JSON ("image": "<hash>").
    m = re.search(r'"image"\s*:\s*"([a-z0-9-]{20,})"', html, re.I)
    if m and SHOPEE_HASH.match(m.group(1)):
        return f"https://down-br.img.susercontent.com/file/{m.group(1)}", "json_image"
    return None, None


SITE_FINDERS: dict = {"mercadolivre": _ml_main, "olx": _olx_main, "shopee": _shopee_main}
NORMALIZE: dict = {"mercadolivre": ml_hires, "olx": olx_original, "shopee": shopee_file}


def find_main_image(html: str, store: str, base_url: str) -> tuple:
    """Procura a foto principal no HTML. Retorna (url, método) ou (None, None).

    Ordem: seletor específico da loja -> og:image -> JSON-LD do produto -> twitter:image.
    """
    soup = BeautifulSoup(html, "lxml")
    u, how = SITE_FINDERS[store](soup, html, base_url)
    if u:
        return u, how
    norm = NORMALIZE[store]
    og = _abs(_meta(soup, "og:image:secure_url", "og:image"), base_url)
    if og:
        return norm(og), "og_image"
    for img in _jsonld_product_images(soup):
        a = _abs(img, base_url)
        if a:
            return norm(a), "json_ld"
    tw = _abs(_meta(soup, "twitter:image", "twitter:image:src"), base_url)
    if tw:
        return norm(tw), "twitter_image"
    return None, None


# ---------------------------------------------------------------- APIs públicas (plano B)

ML_ITEM = re.compile(r"MLB-?(\d{6,})", re.I)
ML_PRODUCT = re.compile(r"/p/(MLB\d{6,})", re.I)
SHOPEE_IDS = re.compile(r"(?:-i\.|/product/)(\d+)[./](\d+)")


def _ml_api(page_url: str, get: Callable) -> Optional[str]:
    m = ML_PRODUCT.search(page_url)
    api = f"https://api.mercadolibre.com/products/{m.group(1).upper()}" if m else None
    if not api:
        m = ML_ITEM.search(page_url)
        api = f"https://api.mercadolibre.com/items/MLB{m.group(1)}" if m else None
    if not api:
        return None
    r = get(api, headers={"Accept": "application/json"})
    if r.status_code != 200:
        return None
    pics = (r.json() or {}).get("pictures") or []
    if pics:
        u = pics[0].get("secure_url") or pics[0].get("url")
        return ml_hires(u) if u else None
    return None


def _shopee_api(page_url: str, get: Callable) -> Optional[str]:
    m = SHOPEE_IDS.search(page_url)
    if not m:
        return None
    shop_id, item_id = m.group(1), m.group(2)
    api = f"https://shopee.com.br/api/v4/pdp/get_pc?item_id={item_id}&shop_id={shop_id}"
    r = get(api, headers={"Accept": "application/json", "Referer": page_url})
    if r.status_code != 200:
        return None
    try:
        data = r.json()
    except ValueError:
        return None
    item = ((data or {}).get("data") or {}).get("item") or {}
    img = item.get("image") or ((item.get("images") or [None])[0])
    return f"https://down-br.img.susercontent.com/file/{img}" if img else None


API_FALLBACK: dict = {"mercadolivre": _ml_api, "shopee": _shopee_api}


# ---------------------------------------------------------------- rede


class Fetcher:
    """HTTP com redirecionamentos conferidos um a um contra a lista de domínios."""

    def __init__(self, session: Optional[requests.Session] = None):
        self.s = session or requests.Session()

    def get(self, url: str, ua: str = BROWSER_UA, headers: Optional[dict] = None, hosts_ok=None, max_bytes=MAX_HTML_BYTES):
        hosts_ok = hosts_ok or (lambda u: detect_store(u) is not None or urlsplit(u).hostname == "api.mercadolibre.com")
        h = {
            "User-Agent": ua,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        }
        h.update(headers or {})
        for _ in range(MAX_REDIRECTS + 1):
            if urlsplit(url).scheme != "https" or not hosts_ok(url):
                raise ScraperError("Link fora das lojas suportadas.", "dominio", 400)
            r = self.s.get(url, headers=h, timeout=TIMEOUT, allow_redirects=False, stream=True)
            if r.is_redirect or r.status_code in (301, 302, 303, 307, 308):
                loc = r.headers.get("Location")
                r.close()
                if not loc:
                    break
                url = urljoin(url, loc)
                if url.startswith("http://"):
                    url = "https://" + url[len("http://"):]
                continue
            body = b""
            for chunk in r.iter_content(65536):
                body += chunk
                if len(body) > max_bytes:
                    r.close()
                    raise ScraperError("Resposta grande demais.", "tamanho", 413)
            r._content = body
            r.final_url = url
            return r
        raise ScraperError("Redirecionamentos demais.", "redirect", 400)


def extract_main_image(page_url: str, fetcher: Optional[Fetcher] = None) -> Result:
    """Encontra a URL da foto principal de um anúncio."""
    page_url = (page_url or "").strip()
    store = detect_store(page_url)
    if urlsplit(page_url).scheme not in ("http", "https") or not store:
        raise ScraperError("Use um link do Mercado Livre, OLX ou Shopee.", "loja", 400)
    if page_url.startswith("http://"):
        page_url = "https://" + page_url[len("http://"):]
    f = fetcher or Fetcher()
    tried = []
    final = page_url

    for ua_name, ua in (("navegador", BROWSER_UA), ("preview", PREVIEW_UA)):
        try:
            r = f.get(final, ua=ua)
        except requests.RequestException as e:
            tried.append(f"{ua_name}: falha de rede ({type(e).__name__})")
            continue
        final = r.final_url
        store = detect_store(final) or store
        tried.append(f"{ua_name}: HTTP {r.status_code}, {len(r.content)} bytes")
        if r.status_code != 200:
            continue
        u, how = find_main_image(r.text, store, final)
        if u and is_image_host(u):
            return Result(store, final, u, f"{ua_name}/{how}", tried)
        tried.append(f"{ua_name}: nenhuma foto no HTML")

    api = API_FALLBACK.get(store)
    if api:
        try:
            u = api(final, lambda url, headers=None: f.get(url, headers=headers))
        except (requests.RequestException, ValueError, ScraperError) as e:
            u = None
            tried.append(f"api: {type(e).__name__}")
        if u and is_image_host(u):
            return Result(store, final, u, "api", tried)
        tried.append("api: sem foto")

    err = ScraperError("Não foi possível encontrar a foto desse anúncio.", "sem_foto", 422)
    err.tried = tried
    raise err


def _check_image(data: bytes) -> Image.Image:
    kind = next((k for magic, k in IMAGE_MAGIC.items() if data.startswith(magic)), None)
    if not kind and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        kind = "webp"
    if not kind:
        raise ScraperError("O arquivo baixado não é uma imagem JPEG, PNG ou WebP.", "formato", 422)
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    try:
        with Image.open(io.BytesIO(data)) as probe:
            probe.verify()
        img = Image.open(io.BytesIO(data))
        img.load()
    except (Image.DecompressionBombError, OSError, SyntaxError) as e:
        raise ScraperError("Imagem corrompida ou grande demais.", "imagem", 422) from e
    if min(img.size) < MIN_SIDE:
        raise ScraperError("Imagem pequena demais para um story.", "pequena", 422)
    return img


def download_image(image_url: str, fetcher: Optional[Fetcher] = None, referer: Optional[str] = None) -> tuple:
    """Baixa e valida a imagem. Retorna (bytes, info)."""
    if not is_image_host(image_url):
        raise ScraperError("Imagem fora dos CDNs das lojas.", "dominio", 400)
    f = fetcher or Fetcher()
    headers = {"Accept": "image/avif,image/webp,image/jpeg,image/png,*/*;q=0.8"}
    if referer:
        headers["Referer"] = referer
    r = f.get(image_url, headers=headers, hosts_ok=is_image_host, max_bytes=MAX_IMAGE_BYTES)
    if r.status_code != 200:
        raise ScraperError(f"O CDN respondeu HTTP {r.status_code}.", "download", 502)
    img = _check_image(r.content)
    info = {
        "content_type": r.headers.get("Content-Type", ""),
        "format": img.format,
        "width": img.size[0],
        "height": img.size[1],
        "bytes": len(r.content),
    }
    return r.content, info


def make_story(image_bytes: bytes) -> bytes:
    """Monta um story 1080x1920 simples com a foto (prova de que a imagem é utilizável).

    Mesma ideia da ferramenta Produto: fundo desfocado + foto inteira centralizada.
    Recodifica do zero, sem metadados.
    """
    img = _check_image(image_bytes)
    img = ImageOps.exif_transpose(img).convert("RGB")
    bg = ImageOps.fit(img, (STORY_W, STORY_H)).filter(ImageFilter.GaussianBlur(40))
    fg = ImageOps.contain(img, (STORY_W - 120, int(STORY_H * 0.6)))
    bg.paste(fg, ((STORY_W - fg.width) // 2, (STORY_H - fg.height) // 2))
    out = io.BytesIO()
    bg.save(out, "JPEG", quality=90)
    return out.getvalue()
