"""Teste com anúncios reais (usa a rede). Não roda no CI.

Uso (dentro da pasta scraper/): python live_check.py [URL ...]
Sem argumentos, usa a lista abaixo. Para cada anúncio: encontra a foto principal,
baixa, valida e monta um story 1080x1920 em scraper/out/ (pasta ignorada pelo git:
as fotos são dos anunciantes e não podem ser commitadas, AGENTS.md A11).
"""

import json
import os
import sys
import time

from autostory_scraper.core import ScraperError, download_image, extract_main_image, make_story

URLS = [
    "https://produto.mercadolivre.com.br/MLB-4079846257-fone-bluetooth-touch-portatil-case-carregadora-bluetooth-_JM",
    "https://produto.mercadolivre.com.br/MLB-3957464585-fone-de-ouvido-st-127-bluetooth-regulavel-_JM",
    "https://sp.olx.com.br/sao-paulo-e-regiao/celulares/iphone-17-pro-256gb-blue-novissimo-nota-fiscal-garantia-apple-12x-credito-troco-1557892333",
    "https://sp.olx.com.br/sao-paulo-e-regiao/celulares/iphone-18-pro-max-256gb-roxo-1557710817",
    "https://shopee.com.br/Fone-De-Ouvido-Bluetooth-Sem-Fio-JBL-Tune-780NC-Branco-i.1013785477.23294954689",
    "https://shopee.com.br/Capa-Capinha-de-Celular-Personalizada-com-3-Fotos-i.359172009.5879083683",
]


def load_env():
    """Lê ML_CLIENT_ID/ML_CLIENT_SECRET do .env do projeto, se existir (não sobrescreve o ambiente)."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            k, sep, v = line.strip().partition("=")
            if sep and k.startswith("ML_") and v and k not in os.environ:
                os.environ[k] = v.strip().strip('"')


def main(urls):
    load_env()
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
    os.makedirs(out_dir, exist_ok=True)
    report = []
    for i, url in enumerate(urls, 1):
        row = {"url": url}
        t = time.time()
        try:
            res = extract_main_image(url)
            row.update(store=res.store, image=res.image_url, method=res.method, tried=res.tried)
            data, info = download_image(res.image_url, referer=res.page_url)
            row["download"] = info
            base = os.path.join(out_dir, f"{i:02d}-{res.store}")
            with open(base + "-foto." + info["format"].lower(), "wb") as fh:
                fh.write(data)
            with open(base + "-story.jpg", "wb") as fh:
                fh.write(make_story(data))
            row["ok"] = True
        except ScraperError as e:
            row.update(ok=False, error=str(e), code=e.code, tried=getattr(e, "tried", row.get("tried")))
        except Exception as e:  # relatório honesto: qualquer outra falha também aparece
            row.update(ok=False, error=f"{type(e).__name__}: {e}")
        row["segundos"] = round(time.time() - t, 1)
        report.append(row)
        print(json.dumps(row, ensure_ascii=False), flush=True)
    ok = sum(1 for r in report if r["ok"])
    print(f"\n{ok}/{len(report)} anúncios com foto extraída, baixada e montada em story.")
    with open(os.path.join(out_dir, "relatorio.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    return 0 if ok == len(report) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or URLS))
