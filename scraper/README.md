# Robô de foto principal (Python)

Lê o HTML de anúncios do **Mercado Livre**, **OLX** e **Shopee**, encontra a foto principal, baixa e valida.

```bash
cd scraper
pip install -r requirements.txt
python -m autostory_scraper "<link do anúncio>" --download foto.jpg --story story.jpg
```

Saída: um JSON em stdout (`{"ok": true, "store", "image", "method", ...}` ou `{"ok": false, "code", "error"}`).

Como a foto é encontrada, em ordem:
1. HTML como navegador: seletor da galeria de cada loja (primeira foto), depois `og:image`, JSON-LD do produto e `twitter:image`.
2. HTML como robô de preview de links (a Shopee só entrega as meta tags para ele).
3. API pública como plano B (Mercado Livre `/items` ou `/products`; Shopee `get_pc`).

Guardas: só links das três lojas (cada redirecionamento é conferido), só imagens dos CDNs das lojas, limite de tamanho, magic bytes e decodificação com limite de pixels.

Testes:
- `python -m unittest discover -s tests` — offline, HTML e imagens sintéticos.
- `python live_check.py` — anúncios reais (usa a rede). Grava fotos e stories em `scraper/out/`, que fica fora do git.
