"""Check offline how fish names combine Wikidata labels, taxon common names and curated names."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("import_fish_names", ROOT / "scripts/import-fish-names.py")
fish = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fish)

NAMES = ["Esox lucius", "Sander lucioperca"]
LANGS = ["cs", "de", "ga", "mt"]


def row(name, value, lang):
    return {"name": {"value": name}, "label": {"value": value, "xml:lang": lang}}


def answers(text):
    """Serve fixed results instead of Wikidata; names are placeholders, not real vernacular names."""
    if fish.PREDICATES["labels"] in text:
        return [
            row("Esox lucius", "Pike label de", "de"),
            row("Esox lucius", "Esox lucius", "mt"),
            row("Sander lucioperca", "Zander label ga", "ga"),
        ]
    return [
        row("Esox lucius", "Pike common de", "de"),
        row("Esox lucius", "Pike common mt long", "mt"),
        row("Esox lucius", "Pike mt", "mt"),
        row("Esox lucius", "  Pike   mt  ", "mt"),
        row("Sander lucioperca", "x" * 91, "mt"),
        row("Sander lucioperca", "Zander common ga", "ga"),
    ]


class FishNameImport(unittest.TestCase):
    def collect(self):
        labels = fish.collect(NAMES, LANGS, {}, fish.PREDICATES["labels"], answers, pause=0)
        common = fish.collect(NAMES, LANGS, {}, fish.PREDICATES["common"], answers, pause=0)
        return labels, common

    def test_query_matches_exact_species_and_languages(self):
        text = fish.query("wdt:P1843", NAMES, LANGS)
        self.assertIn('VALUES ?name { "Esox lucius" "Sander lucioperca" }', text)
        self.assertIn("wdt:P225 ?name; wdt:P105 wd:Q7432; wdt:P1843 ?label", text)
        self.assertIn('FILTER(LANG(?label) IN ("cs","de","ga","mt"))', text)

    def test_label_comes_first_and_common_name_fills_gaps(self):
        labels, common = self.collect()
        self.assertEqual(fish.names_for("de", NAMES, labels, common, {}, {}), {"Esox lucius": "Pike label de"})
        self.assertEqual(fish.names_for("ga", NAMES, labels, common, {}, {}), {"Sander lucioperca": "Zander label ga"})
        # A label that repeats the scientific name, extra spaces and overlong names are ignored.
        self.assertEqual(fish.names_for("mt", NAMES, labels, common, {}, {}), {"Esox lucius": "Pike mt"})
        self.assertEqual(common["Esox lucius"]["mt"], ["Pike common mt long", "Pike mt"])

    def test_curated_and_observed_names(self):
        labels, common = self.collect()
        curated = {"Sander lucioperca": {"de": "Curated de"}}
        observed = {"Esox lucius": "Observed cs", "Sander lucioperca": "Observed cs 2"}
        self.assertEqual(
            fish.names_for("de", NAMES, labels, common, curated, observed),
            {"Esox lucius": "Pike label de", "Sander lucioperca": "Curated de"},
        )
        labels["Esox lucius"]["cs"] = "Label cs"
        self.assertEqual(
            fish.names_for("cs", NAMES, labels, common, {}, observed),
            {"Esox lucius": "Label cs", "Sander lucioperca": "Observed cs 2"},
        )

    def test_older_label_caches_and_resumed_imports(self):
        calls = []

        def counted(text):
            calls.append(text)
            return answers(text)

        self.assertEqual(fish.pick("Single label"), "Single label")
        cache = {"Esox lucius": {"de": "Cached label"}}
        fish.collect(NAMES, LANGS, cache, fish.PREDICATES["labels"], counted, pause=0)
        self.assertEqual(len(calls), 1)
        self.assertNotIn('"Esox lucius"', calls[0])
        self.assertEqual(fish.names_for("de", NAMES, cache, {}, {}, {}), {"Esox lucius": "Cached label"})

    def test_saves_each_batch(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "labels.json"
            store = lambda data: path.write_text(json.dumps(data, ensure_ascii=False))
            fish.collect(NAMES, LANGS, {}, fish.PREDICATES["labels"], answers, pause=0, save=store)
            self.assertEqual(json.loads(path.read_text())["Esox lucius"]["de"], ["Pike label de"])


if __name__ == "__main__":
    unittest.main()
