"""Uso: python -m autostory_scraper URL [--download foto.jpg] [--story story.jpg]

Imprime um JSON em stdout: {"ok": true, "store", "url", "image", "method", ...}
ou {"ok": false, "code", "error"}. O servidor Node lê esse JSON.
"""

import argparse
import json
import sys

from .core import ScraperError, download_image, extract_main_image, make_story


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="autostory_scraper")
    p.add_argument("url")
    p.add_argument("--download", help="salva a foto principal neste arquivo")
    p.add_argument("--story", help="salva um story 1080x1920 de teste neste arquivo")
    a = p.parse_args(argv)
    try:
        res = extract_main_image(a.url)
        out = {"ok": True, **res.as_dict()}
        if a.download or a.story:
            data, info = download_image(res.image_url, referer=res.page_url)
            out["download"] = info
            if a.download:
                open(a.download, "wb").write(data)
            if a.story:
                open(a.story, "wb").write(make_story(data))
                out["story"] = a.story
    except ScraperError as e:
        out = {"ok": False, "code": e.code, "status": e.status, "error": str(e), "tried": getattr(e, "tried", [])}
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
