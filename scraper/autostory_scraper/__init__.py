"""Robô que encontra e baixa a foto principal de anúncios do Mercado Livre, OLX e Shopee."""

from .core import (
    ScraperError,
    detect_store,
    download_image,
    extract_main_image,
    find_main_image,
    make_story,
)

__all__ = [
    "ScraperError",
    "detect_store",
    "download_image",
    "extract_main_image",
    "find_main_image",
    "make_story",
]
