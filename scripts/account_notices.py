"""Correct the obsolete pilot notice without replacing other approved deployment disclosures."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def deployment_notices(config):
    """Read either supported format and migrate only the exact former pilot notice."""
    notices = dict(config.get("deploymentNotices", {}))
    if not notices:
        notices = {locale: config[key] for locale, key in (("cs", "deploymentCs"), ("en", "deploymentEn"))
                   if key in config}
    corrections = json.loads((ROOT / "data/account-notice-corrections.json").read_text(encoding="utf-8"))
    if config.get("url") == corrections["origin"]:
        for locale, correction in corrections["notices"].items():
            if notices.get(locale) == correction["previous"]:
                notices[locale] = correction["current"]
    return notices
