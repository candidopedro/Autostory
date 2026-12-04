# Robô de foto principal (Python)

Encontra a foto principal de anúncios do **Mercado Livre**, **OLX** e **Shopee**. O campo de link da ferramenta **Produto** envia os links dessas lojas para cá (`server/pyscraper.js`).

```bash
cd scraper
pip install -r requirements.txt
python -m autostory_scraper "<link do anúncio>" --download foto.jpg --story story.jpg
```

Saída: um JSON em stdout (`{"ok": true, "store", "image", "title", "price", "method", ...}` ou `{"ok": false, "code", "error", "tried"}`).

## Como a foto é encontrada

- **Mercado Livre**: API oficial (`/items/MLB…` ou `/products/MLB…`), com token da aplicação (OAuth `client_credentials`) gerado a partir de `ML_CLIENT_ID` e `ML_CLIENT_SECRET`. O token fica em memória até perto de expirar. Links curtos `meli.la` são seguidos só para achar o código MLB.
- **OLX** e **Shopee**: uma leitura do HTML, como navegador comum: galeria da loja (primeira foto), depois `og:image`, JSON-LD do produto e `twitter:image`.
- Se nada der certo, o código é `manual` e o site oferece **Adicionar fotos do dispositivo**.

O robô **não** se disfarça (outro User-Agent de crawler, impressão digital TLS de navegador, navegador automatizado) para driblar bloqueios anti-robô. Decisão do dono do projeto em 2026-12-04, depois do teste real abaixo.

## Guardas

- Só links das três lojas; cada redirecionamento é conferido de novo (evita SSRF).
- Só imagens dos CDNs das lojas, com limite de tamanho, magic bytes e decodificação com limite de pixels.
- O processo filho recebe só as variáveis de que precisa (sem `GEMINI_API_KEY`). Segredos nunca aparecem em mensagens de erro.

## Testes

- `python -m unittest discover -s tests`: offline, HTML e imagens sintéticos. Roda no CI.
- `python live_check.py`: anúncios reais (usa a rede). Grava fotos e stories em `scraper/out/`, que fica fora do git. Para o Mercado Livre, defina `ML_CLIENT_ID` e `ML_CLIENT_SECRET` antes.

Resultado do teste real em 2026-12-04, lendo HTML (antes da API do ML): 0 de 6. Mercado Livre mandou para tela de login, OLX respondeu 403 do Cloudflare, Shopee entregou a página sem a foto.
