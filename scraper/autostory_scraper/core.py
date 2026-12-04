"""Extração da foto principal de anúncios (Mercado Livre, OLX, Shopee).

Fluxo: URL do anúncio -> URL da foto principal -> bytes da imagem validados.
- Mercado Livre: API oficial (o site manda robôs para uma tela de login).
- OLX e Shopee: uma leitura do HTML. Se a loja bloquear, o usuário envia a foto
  manualmente. O robô não se disfarça de navegador nem de outro crawler para driblar
  bloqueios anti-robô (decisão do dono do projeto em 2026-12-04).

Guardas (não remova sem ler o motivo):
- Só aceitamos URLs de anúncio dos domínios das três lojas, e cada redirecionamento é
  conferido de novo. Sem isso o robô viraria um proxy aberto (SSRF).
- Só baixamos imagens dos CDNs das lojas, com limite de tamanho, magic bytes e
  decodificação pelo Pillow com limite de pixels (proteção contra "decompression bomb").
"""

from __future__ import annotations

import io
import json
import os
import re
import time
from dataclasses import dataclass, field
from typing import Optional
from urllib.parse import unquote, urljoin, urlsplit

import requests
from bs4 import BeautifulSoup
from PIL import Image, ImageFilter, ImageOps

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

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
    title: str = ""
    price: str = ""

    def as_dict(self) -> dict:
        return {
            "store": self.store,
            "url": self.page_url,
            "image": self.image_url,
            "method": self.method,
            "title": self.title,
            "price": self.price,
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


# ---------------------------------------------------------------- Mercado Livre: API oficial

ML_API = "https://api.mercadolibre.com"
ML_TOKEN_URL = ML_API + "/oauth/token"
# Ordem importa: o item escolhido (item_id/wid) vale mais que o produto de catálogo (/p/).
ML_ITEM_PARAM = re.compile(r"(?:item_id|wid)(?:%3A|[:=])(MLB)-?(\d{6,})", re.I)
ML_PRODUCT = re.compile(r"/p/(MLB)(\d{6,})", re.I)
ML_ITEM = re.compile(r"(MLB)-?(\d{6,})", re.I)

_token_cache: dict = {}


def ml_ids(url: str) -> tuple:
    """Extrai ("items"|"products", "MLB123") de um link do Mercado Livre, inclusive de dentro
    do parâmetro go= da página de verificação para onde o site manda acessos automáticos."""
    text = unquote(unquote(url))
    m = ML_ITEM_PARAM.search(text)
    if m:
        return "items", "MLB" + m.group(2)
    m = ML_PRODUCT.search(text)
    if m:
        return "products", "MLB" + m.group(2)
    m = ML_ITEM.search(text)
    if m:
        return "items", "MLB" + m.group(2)
    return None, None


def ml_access_token(session: requests.Session, now: Optional[float] = None) -> Optional[str]:
    """Token da aplicação (OAuth client_credentials) a partir de ML_CLIENT_ID/ML_CLIENT_SECRET,
    guardado em memória até perto de expirar. ML_ACCESS_TOKEN, se definido, é usado direto."""
    direct = os.environ.get("ML_ACCESS_TOKEN", "").strip()
    if direct:
        return direct
    cid = os.environ.get("ML_CLIENT_ID", "").strip()
    secret = os.environ.get("ML_CLIENT_SECRET", "").strip()
    if not (cid and secret):
        return None
    now = time.time() if now is None else now
    cached = _token_cache.get(cid)
    if cached and cached[1] > now:
        return cached[0]
    r = session.post(
        ML_TOKEN_URL,
        data={"grant_type": "client_credentials", "client_id": cid, "client_secret": secret},
        headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
        timeout=TIMEOUT,
        allow_redirects=False,
    )
    if r.status_code != 200:
        # Nunca incluir o segredo ou a resposta na mensagem (AGENTS.md A8).
        raise ScraperError("Não foi possível autenticar na API do Mercado Livre.", "ml_auth", 502)
    data = r.json()
    tok = data.get("access_token")
    if not tok:
        raise ScraperError("Não foi possível autenticar na API do Mercado Livre.", "ml_auth", 502)
    _token_cache[cid] = (tok, now + max(60, int(data.get("expires_in", 3600)) - 120))
    return tok


def ml_from_api(kind: str, mlb: str, token: str, fetcher: "Fetcher") -> dict:
    r = fetcher.get(
        f"{ML_API}/{kind}/{mlb}",
        headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
    )
    if r.status_code in (401, 403):
        _token_cache.clear()
        raise ScraperError("A API do Mercado Livre recusou o acesso.", "ml_auth", 502)
    if r.status_code == 404:
        raise ScraperError("Anúncio não encontrado no Mercado Livre.", "nao_encontrado", 404)
    if r.status_code != 200:
        raise ScraperError(f"A API do Mercado Livre respondeu HTTP {r.status_code}.", "ml_api", 502)
    data = r.json() or {}
    pics = data.get("pictures") or []
    img = (pics[0].get("secure_url") or pics[0].get("url")) if pics else None
    if not img:
        raise ScraperError("O anúncio não tem fotos na API do Mercado Livre.", "sem_foto", 422)
    price = data.get("price")
    if price is None:
        price = (data.get("buy_box_winner") or {}).get("price")
    return {
        "image": ml_hires(_abs(img, ML_API) or img),
        "title": (data.get("title") or data.get("name") or "")[:140],
        "price": f"{float(price):.2f}" if isinstance(price, (int, float)) else "",
    }


# ---------------------------------------------------------------- rede


def _api_or_store(u: str) -> bool:
    return detect_store(u) is not None or urlsplit(u).hostname == "api.mercadolibre.com"


class Fetcher:
    """HTTP com redirecionamentos conferidos um a um contra a lista de domínios."""

    def __init__(self, session: Optional[requests.Session] = None):
        self.s = session or requests.Session()

    def get(self, url: str, ua: str = BROWSER_UA, headers: Optional[dict] = None, hosts_ok=None, max_bytes=MAX_HTML_BYTES):
        hosts_ok = hosts_ok or _api_or_store
        h = {
            "User-Agent": ua,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        }
        h.update(headers or {})
        visited = [url]
        for _ in range(MAX_REDIRECTS + 1):
            if urlsplit(url).scheme != "https" or not hosts_ok(url):
                raise ScraperError("Link fora das lojas suportadas.", "dominio", 400)
            r = self.s.get(url, headers=h, timeout=TIMEOUT, allow_redirects=False, stream=True)
            if r.status_code in (301, 302, 303, 307, 308):
                loc = r.headers.get("Location")
                r.close()
                if not loc:
                    break
                url = urljoin(url, loc)
                if url.startswith("http://"):
                    url = "https://" + url[len("http://"):]
                visited.append(url)
                continue
            body = b""
            for chunk in r.iter_content(65536):
                body += chunk
                if len(body) > max_bytes:
                    r.close()
                    raise ScraperError("Resposta grande demais.", "tamanho", 413)
            r._content = body
            r.final_url = url
            r.visited = visited
            return r
        raise ScraperError("Redirecionamentos demais.", "redirect", 400)


MANUAL_MSG = "Não foi possível pegar a foto desse anúncio automaticamente. Adicione as fotos do dispositivo."


def _manual(tried: list) -> ScraperError:
    err = ScraperError(MANUAL_MSG, "manual", 422)
    err.tried = tried
    return err


def extract_main_image(page_url: str, fetcher: Optional[Fetcher] = None) -> Result:
    """Encontra a URL da foto principal de um anúncio.

    Mercado Livre: API oficial (precisa de ML_CLIENT_ID/ML_CLIENT_SECRET).
    OLX e Shopee: uma leitura do HTML como navegador comum. Sem tentativas de driblar
    bloqueios anti-robô: se a loja bloquear, o usuário envia a foto manualmente.
    """
    page_url = (page_url or "").strip()
    store = detect_store(page_url)
    if urlsplit(page_url).scheme not in ("http", "https") or not store:
        raise ScraperError("Use um link do Mercado Livre, OLX ou Shopee.", "loja", 400)
    if page_url.startswith("http://"):
        page_url = "https://" + page_url[len("http://"):]
    f = fetcher or Fetcher()
    tried: list = []

    if store == "mercadolivre":
        try:
            token = ml_access_token(f.s)
        except (requests.RequestException, ValueError, ScraperError) as e:
            tried.append(f"api: token ({getattr(e, 'code', type(e).__name__)})")
            raise _manual(tried)
        if not token:
            tried.append("api: ML_CLIENT_ID/ML_CLIENT_SECRET não configurados")
            raise _manual(tried)
        kind, mlb = ml_ids(page_url)
        final = page_url
        if not mlb:
            # Link curto (meli.la): segue os redirecionamentos só para achar o código MLB.
            try:
                r = f.get(page_url)
                for u in r.visited:
                    kind, mlb = ml_ids(u)
                    if mlb:
                        final = u if detect_store(u) else page_url
                        break
            except requests.RequestException as e:
                tried.append(f"link curto: falha de rede ({type(e).__name__})")
        if not mlb:
            tried.append("api: código MLB não encontrado no link")
            raise _manual(tried)
        try:
            data = ml_from_api(kind, mlb, token, f)
        except requests.RequestException as e:
            tried.append(f"api: falha de rede ({type(e).__name__})")
            raise _manual(tried)
        except ScraperError as e:
            tried.append(f"api: {e.code}")
            if e.code == "nao_encontrado":
                raise
            raise _manual(tried)
        if not is_image_host(data["image"]):
            tried.append("api: imagem fora do CDN")
            raise _manual(tried)
        return Result(store, final, data["image"], f"api/{kind}", tried, data["title"], data["price"])

    try:
        r = f.get(page_url)
    except requests.RequestException as e:
        tried.append(f"html: falha de rede ({type(e).__name__})")
        raise _manual(tried)
    final = r.final_url
    store = detect_store(final) or store
    tried.append(f"html: HTTP {r.status_code}, {len(r.content)} bytes")
    if r.status_code == 200:
        u, how = find_main_image(r.text, store, final)
        if u and is_image_host(u):
            return Result(store, final, u, f"html/{how}", tried)
        tried.append("html: nenhuma foto no HTML")
    raise _manual(tried)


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
