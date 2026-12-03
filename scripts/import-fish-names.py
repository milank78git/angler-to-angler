"""Import CC0 Wikidata fish names by exact scientific species name, keeping country data independent.

Each language takes the taxon item's label. When that label is missing or only repeats the
scientific name, the taxon common name (P1843) in the same language fills the gap.
"""
import argparse
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "app/src/main/assets"
ENDPOINT = "https://query.wikidata.org/sparql?"
AGENT = {"User-Agent": "AnglerToAngler/0.15 fish dictionary"}
# Item labels come first; taxon common names cover languages whose label is missing.
PREDICATES = {"labels": "rdfs:label", "common": "wdt:P1843"}


def query(predicate, batch, langs):
    """Select names of species items with one of the exact scientific names in the batch."""
    literal = " ".join(json.dumps(n, ensure_ascii=False) for n in batch)
    languages = ",".join(json.dumps(lang) for lang in langs)
    return (
        "SELECT DISTINCT ?name ?label WHERE { VALUES ?name { " + literal + " } "
        "?taxon wdt:P225 ?name; wdt:P105 wd:Q7432; " + predicate + " ?label . "
        "FILTER(LANG(?label) IN (" + languages + ")) }"
    )


def fetch(text):
    """Run one SPARQL query, retrying transient network and parsing failures."""
    uri = ENDPOINT + urllib.parse.urlencode({"query": text, "format": "json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(uri, headers=AGENT), timeout=55) as res:
                return json.load(res)["results"]["bindings"]
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(3 * (1 + attempt))


def collect(names, langs, cache, predicate, get=fetch, pause=0.8, save=None):
    """Fill the cache with every uncached species as {language: [names]}."""
    missing = [n for n in names if n not in cache]
    for pos in range(0, len(missing), 24):
        batch = missing[pos:pos + 24]
        rows = get(query(predicate, batch, langs))
        for name in batch:
            cache[name] = {}
        for row in rows:
            name = row["name"]["value"]
            value = " ".join(row["label"]["value"].split())
            lang = row["label"]["xml:lang"]
            if name in batch and value and value.casefold() != name.casefold() and len(value) <= 90:
                known = cache[name].setdefault(lang, [])
                if value not in known:
                    known.append(value)
        if save:
            save(cache)
        if pause:
            time.sleep(pause)
    return cache


def pick(values):
    """Choose one name; older caches hold a single label string per language."""
    values = [values] if isinstance(values, str) else values
    # The shortest name, then alphabetical order, keeps repeated imports stable.
    return min(values, key=lambda v: (len(v), v.casefold(), v))


def names_for(lang, names, labels, common, curated, observed):
    """Build one dictionary: labels, then common names, observed Czech names and curated overrides."""
    result = {}
    for name in names:
        for source in (labels, common):
            values = source.get(name, {}).get(lang)
            if values:
                result[name] = pick(values)
                break
    if lang == "cs":
        result = {**{n: observed[n] for n in names if n in observed}, **result}
    result.update({n: values[lang] for n, values in curated.items() if lang in values})
    return result


def main(argv=None, get=fetch):
    args = argparse.ArgumentParser()
    args.add_argument("--names", type=Path, default=ASSETS / "europe-fish.json")
    args.add_argument("--cache", type=Path, required=True)
    args.add_argument("--common-cache", type=Path, help="taxon common names; defaults to a file next to --cache")
    cfg = args.parse_args(argv)
    common_path = cfg.common_cache or cfg.cache.with_name(cfg.cache.stem + "-common.json")
    source = json.loads(cfg.names.read_text())
    names = sorted({f["latin"] for f in source["species"]})
    langs = json.loads((ASSETS / "ui-locales.json").read_text())
    caches = {}
    for key, path in (("labels", cfg.cache), ("common", common_path)):
        cache = json.loads(path.read_text()) if path.exists() else {}
        store = lambda data, path=path: path.write_text(json.dumps(data, ensure_ascii=False))
        caches[key] = collect(names, langs, cache, PREDICATES[key], get, save=store)
    curated = json.loads((ROOT / "data/europe/fish-names.json").read_text())
    if set(curated) - set(names):
        raise ValueError("Curated fish names reference an unknown species")
    observed = json.loads((ROOT / "data/europe/observed-fish-names-cs.json").read_text())
    for lang in langs:
        labels = names_for(lang, names, caches["labels"], caches["common"], curated, observed)
        text = json.dumps(labels, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
        (ASSETS / ("fish-names-" + lang + ".json")).write_text(text)
    print(len(names), "scientific names processed")


if __name__ == "__main__":
    main()
