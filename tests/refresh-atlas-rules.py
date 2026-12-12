"""Exercise daily edition changes, retry behavior, and the independent publication digest."""
from datetime import date
from hashlib import sha256
from contextlib import redirect_stdout, redirect_stderr
import gzip
from http.client import IncompleteRead
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import rule_sources as sources

job = runpy.run_path(str(ROOT / "scripts/refresh-atlas-rules.py"))
release = job["release"]
bundled = {n: (release["ASSETS"] / n).read_text() for n in ("catalog.json", "europe-rules.json")}
day = date(2026, 11, 26)
pike_text = "Each day you can only take from rivers: 1 pike (up to 65cm)"


def definition(body):
    return {"articleClass": "article", "templateSha256": sha256(body.encode()).hexdigest()}


def html(body):
    return '<main><div class="article">' + body + '</div></main>'


def change_size(daily, length):
    return html(f"Each day you can only take from rivers: {daily} pike (up to {length}cm)")


def ris(water, cm, upper=None, extra_fish=()):
    row = {"datumOd": 9, "datumDo": 10, "platny": 11, "jeHajen": 12, "druhRyby": 6, "dolniMira": 13}
    nodes = [["Reactive", 1], {"path": 2}, "/karta-reviru/-/" + water["source"].split("/")[-1],
             {"miryAHajeni": 4}, [5], row, {"id": 7}, 75, None, "2026-06-16", "2026-12-31", True, False, cm]
    if upper:
        row["horniMira"] = len(nodes)
        nodes.append(upper)
    for fish_id, length in extra_fish:
        index = len(nodes)
        nodes[4].append(index)
        nodes.extend([dict(row, druhRyby=index + 1, dolniMira=index + 3), {"id": index + 2}, fish_id, length])
    return '<script type="application/json" id="__NUXT_DATA__">' + json.dumps(nodes) + '</script>'


class DailyRulesTest(unittest.TestCase):
    def test_only_transport_failures_with_current_fallback_are_warnings(self):
        rules = json.loads(bundled["europe-rules.json"])
        source = dict(rules["sources"]["ie"], url="https://example.test/size", checked="2026-11-24", reviewBy="2026-12-31")
        rules["sources"] = {"gbsize": source}
        rules["entries"] = [{"source": "gbsize", "species": ["Esox lucius"], "country": "IE", "maxCm": 65}]
        fixture = dict(bundled, **{"europe-rules.json": json.dumps(rules)})
        waters = json.loads(fixture["catalog.json"])["waters"]
        config = {"sources": {"gbsize": definition("Each day you can only take from rivers: # pike (up to #cm)")},
                  "risSpecies": {"75": "pike", "4": "zander", "51": "barbel"}}
        documents = {source["url"]: change_size(1, 65)} | {
            water["source"]: ris(water, 55, extra_fish=[(4, 45), (51, 25)]) for water in waters}
        def fetch(url):
            value = documents[url]
            if isinstance(value, Exception):
                raise value
            return value
        def refresh(previous):
            return job["refresh_rules"](fixture, previous, day, fetch, lambda url: "unused")
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "imports.json"
            path.write_text(json.dumps(config))
            path.with_name("source-fingerprints.json").write_text("{}")
            with patch.dict(job["refresh_rules"].__globals__, DATA=path):
                previous, issues = refresh({})
                self.assertEqual(issues, [])
                for error, level in [(TimeoutError("Timed out"), "warning"),
                                     (IncompleteRead(b"partial"), "warning"),
                                     (URLError(ConnectionResetError()), "warning"),
                                     (HTTPError(source["url"], 503, "Unavailable", {}, None), "warning"),
                                     (HTTPError(source["url"], 404, "Missing", {}, None), "error"),
                                     (OSError("Unexpected publisher response"), "error")]:
                    with self.subTest(error=type(error).__name__, level=level):
                        documents[source["url"]] = error
                        retained, issues = refresh(previous)
                        self.assertEqual(retained, previous)
                        self.assertEqual([(issue["source"], issue["level"]) for issue in issues], [("gbsize", level)])
                documents[source["url"]] = TimeoutError()
                for field, value in [("reviewBy", "2026-11-25"), ("checked", "2026-12-01")]:
                    stale = json.loads(previous["europe-rules.json"])
                    stale["sources"]["gbsize"][field] = value
                    _, issues = refresh(dict(previous, **{"europe-rules.json": json.dumps(stale)}))
                    self.assertEqual(issues[0]["level"], "error")
                for rows in ([], [dict(rules["entries"][0], validUntil="2026-11-25")]):
                    stale = json.loads(previous["europe-rules.json"])
                    stale["entries"] = rows
                    _, issues = refresh(dict(previous, **{"europe-rules.json": json.dumps(stale)}))
                    self.assertEqual(issues[0]["level"], "error")
                documents[waters[0]["source"]] = TimeoutError()
                _, issues = refresh(previous)
                self.assertEqual([issue["level"] for issue in issues], ["warning", "warning"])
                stale = json.loads(previous["catalog.json"])
                stale["waters"][0]["datedRules"]["pike"][0]["until"] = "2026-11-25"
                _, issues = refresh(dict(previous, **{"catalog.json": json.dumps(stale)}))
                self.assertEqual([issue["level"] for issue in issues], ["warning", "error"])
                _, issues = refresh({})
                self.assertEqual(next(issue["level"] for issue in issues if issue["source"] == waters[0]["id"]), "error")
                documents[source["url"]] = html(pike_text + " except in section A")
                changed, issues = refresh(previous)
                self.assertEqual([issue["level"] for issue in issues], ["error", "warning"])
                self.assertEqual(json.loads(changed["europe-rules.json"])["sources"]["gbsize"]["reviewBy"], "2026-11-25")

    def test_cellar_uses_latest_related_consolidation_and_detects_amendments(self):
        import rule_documents as docs
        rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
        cdm = "http://publications.europa.eu/ontology/cdm#"
        base = "http://publications.europa.eu/resource/"
        metadata = f'''<rdf:RDF xmlns:rdf="{rdf}" xmlns:c="{cdm}">
          <rdf:Description rdf:about="{base}celex/32026R0249">
            <c:consolidated_by rdf:resource="{base}consolidation/2025R0202%2F20261201"/>
            <c:consolidated_by rdf:resource="{base}consolidation/2026R0249%2F20260101_0010030"/>
            <c:consolidated_by rdf:resource="{base}consolidation/2026R0249%2F20260101"/>
          </rdf:Description></rdf:RDF>'''
        scope = {"celex": "32026R0249", "work": "work", "articles": [14]}
        def read(meta, text='<div id="art_14">Fishing rules</div>'):
            with patch.object(docs, "download", side_effect=[(meta, "application/rdf+xml", "utf-8"),
                              ("<html>" + text + "</html>", "application/xhtml+xml", "utf-8")]) as fetch:
                result = docs.cellar_text(scope)
                self.assertIn("2026R0249%2F20260101_0010030", fetch.call_args.args[0])
                return result
        observed = read(metadata)
        self.assertNotEqual(observed, read(metadata.replace("</rdf:Description>",
                            '<c:amended_by rdf:resource="new-act"/></rdf:Description>')))
        self.assertNotEqual(observed, read(metadata, '<div id="art_14">Changed rule</div>'))
        with self.assertRaises(sources.SourceChanged):
            read(metadata, "<html>Document unavailable</html>")

    def test_romanian_fallback_only_on_unavailable_primary(self):
        import rule_documents as docs
        text = "Articolul 1 (1) Species Articolul 3 Restrictions Articolul 7"
        primary = (text.encode(), "text/html", "utf-8")
        mirror = (f'<div class="public-legislation-html">{text}</div>'.encode(), "text/html", "utf-8")
        def read(responses):
            with patch.object(docs, "download", side_effect=responses):
                return docs.romanian_text("official", {"fallback": "mirror"}, lambda text: text)
        self.assertEqual(read([primary]), read([TimeoutError(), mirror]))
        with self.assertRaises(sources.SourceChanged):
            read([(b"Article missing", "text/html", "utf-8"), mirror])

    def test_lithuanian_register_drift_cannot_be_hidden_by_the_mirror(self):
        import rule_documents as docs
        scope = {"format": "lithuanian-register", "document": "id", "fallback": "open-data/", "editionIndex": "index"}
        with patch.object(docs, "lithuanian_text", side_effect=sources.SourceChanged("ambiguous edition")), \
                patch.object(docs, "lithuanian_mirror") as mirror, self.assertRaises(sources.SourceChanged):
            docs.reviewed_fingerprint("register", scope, str)
        mirror.assert_not_called()
        def page(text):
            return text.encode(), "text/html", "utf-8"
        title = page("Seimo kanceliarijos suvestinė redakcija nuo 2026-05-14 ·")
        status = page("2026-05-14 Galiojantis")
        sections = [page(f'<div class="law">{words}</div>') for words in
                    ("11¹. Size limits Papildyta punktu: editorial note", "Annex 2", "Annex 7")]
        with patch.object(docs, "lithuanian_text", side_effect=TimeoutError()), \
                patch.object(docs, "download", side_effect=[title, status, *sections]):
            digest = docs.reviewed_fingerprint("register", scope, str)
        self.assertEqual(digest, sha256("2026-05-14\n111. Size limits\nAnnex 2\nAnnex 7".encode()).hexdigest())
        with patch.object(docs, "download", side_effect=[title, page("2026-12-01 Galiojantis")]), \
                self.assertRaisesRegex(sources.SourceChanged, "disagree"):
            docs.lithuanian_mirror(scope, str)

    def test_danish_print_date_ignored_and_repeal_detected(self):
        import rule_documents as docs
        title = "BEK nr 1198 af 07/06/2021 (Gældende)"
        def extract(day, title):
            stdout = f'Udskriftsdato: {day}\n\n{title}\n' + 'Fishing rules ' * 45
            with patch.object(docs.subprocess, "run") as process:
                process.return_value.stdout = stdout.encode()
                return docs.danish_text(b"%PDF-1.7")
        self.assertEqual(extract("Monday", title), extract("Tuesday", title))
        self.assertNotEqual(extract("Monday", title), extract("Monday", title + " amended"))
        with self.assertRaises(sources.SourceChanged):
            extract("Monday", title.replace("Gældende", "Historisk"))

    def test_one_failed_download_does_not_block_another_source_or_water(self):
        rules = json.loads(bundled["europe-rules.json"])
        first, second = json.loads(bundled["catalog.json"])["waters"]
        pins = json.loads((sources.DATA.parent / "source-fingerprints.json").read_text())
        expected = {source["url"]: pins[key] for key, source in rules["sources"].items() if key in pins}
        documents = {rules["sources"]["cz11"]["url"]: "<div class>",
                     rules["sources"]["cz13"]["url"]: TimeoutError(),
                     first["source"]: ris(first, 53), second["source"]: ris(second, 56)}

        def fetch(url):
            document = documents[url]
            if isinstance(document, Exception):
                raise document
            return document

        previous, _ = job["refresh_rules"](bundled, {}, day, fetch, expected.__getitem__)
        documents[first["source"]] = IncompleteRead(b"partial")
        documents[second["source"]] = ris(second, 63)
        edition, issues = job["refresh_rules"](bundled, previous, date(2026, 11, 27), fetch, expected.__getitem__)
        self.assertEqual({issue["source"] for issue in issues}, {"cz11", "cz13", first["id"]})
        self.assertTrue(any(issue["source"] == "cz13" and "TimeoutError" in issue["reason"] for issue in issues))
        self.assertEqual(json.loads(edition["europe-rules.json"])["sources"]["cz13"]["reviewBy"],
                         rules["sources"]["cz13"]["reviewBy"])
        waters = json.loads(edition["catalog.json"])["waters"]
        before = json.loads(previous["catalog.json"])["waters"]
        self.assertEqual(waters[0], before[0])
        self.assertEqual(waters[1]["datedRules"]["pike"][-1]["minCm"], 63)
        documents[first["source"]] = ris(first, 0, extra_fish=[(4, 55)])
        partial, issues = job["refresh_rules"](bundled, edition, date(2026, 11, 28), fetch, expected.__getitem__)
        self.assertIn({"source": first["id"] + "/pike", "level": "error", "reason": "Invalid local length"}, issues)
        local = json.loads(partial["catalog.json"])["waters"][0]["datedRules"]
        self.assertEqual(local["pike"][-1]["until"], "2026-11-27")
        self.assertEqual(local["zander"][-1]["minCm"], 55)
        self.assertEqual(job["refresh_rules"](bundled, partial, date(2026, 11, 28), fetch, expected.__getitem__),
                         (partial, issues))
        documents[first["source"]] = ris(first, 59)
        recovered, issues = job["refresh_rules"](bundled, partial, date(2026, 11, 29), fetch, expected.__getitem__)
        self.assertEqual({issue["source"] for issue in issues}, {"cz11", "cz13"})
        self.assertEqual(json.loads(recovered["catalog.json"])["waters"][0]["datedRules"]["pike"][-1]["minCm"], 59)

    def test_unusable_or_duplicate_fish_record_does_not_hide_other_fish_in_the_same_water(self):
        water = json.loads(bundled["catalog.json"])["waters"][0]
        species = {"75": "pike", "4": "zander"}
        for lengths in [(0,), (48, 52), (0, 52), (48, 0)]:
            with self.subTest(lengths=lengths):
                extra = [(4, 55)] + [(75, length) for length in lengths[1:]]
                records, issues = sources.local_records(ris(water, lengths[0], extra_fish=extra), water, species)
                self.assertEqual(set(records), {"zander"})
                self.assertEqual(records["zander"]["minCm"], 55)
                self.assertEqual(set(issues), {"pike"})

    def test_unidentifiable_record_cannot_leave_other_sizes_verified_for_that_water(self):
        water = json.loads(bundled["catalog.json"])["waters"][0]
        document = ris(water, 54, extra_fish=[(None, 48)])
        with self.assertRaisesRegex(sources.SourceChanged, "species identity"):
            sources.local_records(document, water, {"75": "pike"})

    def test_weekly_review_checks_other_sources_after_a_truncated_response(self):
        rules = {"sources": {key: {"url": key, "reviewBy": "2099-01-01"} for key in ("first", "next")},
                 "entries": []}

        def fingerprint(url):
            if url == "first":
                raise IncompleteRead(b"partial")
            return "new fingerprint"

        main = job["monitor"]["main"]
        with patch.dict(main.__globals__, validate=lambda: rules, fingerprint=fingerprint), \
                patch.dict(os.environ, GITHUB_STEP_SUMMARY=""), \
                patch.object(sys, "argv", ["review-field-guide", "--check-sources"]), \
                redirect_stderr(io.StringIO()) as log, self.assertRaises(SystemExit) as result:
            main()
        self.assertEqual(result.exception.code, 1)
        self.assertIn("first: manual source check required", log.getvalue())
        self.assertIn("next: changed source", log.getvalue())

    def test_collection_reports_source_failures_without_blocking_a_valid_edition(self):
        for issues in ([], [{"source": "ie", "level": "error", "reason": "Changed document"},
                            {"source": "lt", "level": "warning", "reason": "Retaining current rules after timeout"}]):
            with self.subTest(issues=issues), tempfile.TemporaryDirectory() as work:
                root = Path(work)
                output, summary = root / "output", root / "summary"
                with patch.dict(os.environ, GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=str(summary)), \
                        patch.dict(job["collect"].__globals__, refresh_rules=lambda *args: (bundled, issues)), \
                        redirect_stdout(io.StringIO()) as digest, redirect_stderr(io.StringIO()):
                    job["collect"](root, {}, day)
                data = (root / "rules.json").read_bytes()
                self.assertEqual(json.loads(data), bundled)
                self.assertEqual(digest.getvalue().strip(), sha256(data).hexdigest())
                self.assertEqual(output.read_text(), "".join(
                    f'{level}_count={sum(issue["level"] == level for issue in issues)}\n' for level in ("error", "warning")))
                for issue in issues:
                    self.assertIn(issue["reason"], summary.read_text())

    def test_scoped_article_ignores_layout_and_detects_missing_or_repeated_sections(self):
        def extract(document):
            return sources.Article("mb-30", exact=True, visible_only=True).extract(document)

        article = '<div class="mb-30"><div>Season</div>ends in May</div>'
        self.assertEqual(extract(article), extract('<div class="menu mb-30">New menu</div>' + article))
        self.assertEqual(extract(article), extract(article.replace('Season', '<style>.updated{}</style>Season')))
        self.assertNotEqual(extract(article), extract(article.replace('May', 'June')))
        for page in (article + article, article[:-6], '<div class="menu mb-30">No article</div>'):
            with self.assertRaises(sources.SourceChanged):
                extract(page)

    def test_legal_end_dates_count_each_rule_separately_from_source_reviews(self):
        rules = {'sources': {'a': {'reviewBy': '2027-02-01'}, 'b': {'reviewBy': '2026-11-25'}},
                 'entries': [{'source': 'a', 'validUntil': '2026-12-31'}] * 2}
        dates = job['monitor']['review_deadlines'](rules, {'until': '2027-02-01'}, set())
        self.assertIn(('2026-11-25', 'Source reviews × 1 (b)'), dates)
        self.assertIn(('2026-12-31', 'Rule end dates × 2 (a × 2)'), dates)

    def test_czech_sizes_keep_different_trout_and_nontrout_limits(self):
        text = "Title (2) a) Z (Sander lucioperca) 45 cm, b) H (Hucho hucho) 65 cm. (3) a) H (Hucho hucho) 70 cm."
        wrapped = definition(text.replace("45 cm", "# cm").replace("65 cm", "# cm").replace("70 cm", "# cm"))
        rows = [{"species": ["Sander lucioperca"]}, {"species": ["Hucho hucho"]}]
        found = sources.extract_national("cz11", wrapped, rows, html(text))
        self.assertEqual([(r["scope"], r["minCm"]) for r in found], [("nontrout", 45), ("nontrout", 65), ("cztrout", 70)])
        with self.assertRaises(sources.SourceChanged):
            sources.extract_national("cz11", wrapped, rows, html(text.replace("Title", "Title with exception")))

    def test_cross_year_closure_and_disagreeing_authority_dates(self):
        text = "(1) Od 1. prosince do 15. dubna scope"
        adapter = definition("(1) Od # do # scope") | {"months": json.loads(sources.DATA.read_bytes())["sources"]["cz13"]["months"],
                                                      "paragraphs": {"allFreshwater": "1"}}
        row = {"species": [], "allFreshwater": True}
        self.assertEqual(sources.extract_national("cz13", adapter, [row], html(text))[0]["closed"], ["12-01", "04-15"])
        with self.assertRaises(ValueError):
            sources.extract_national("cz13", adapter, [row], html(text.replace("15.", "31.")))
        with self.assertRaises(sources.SourceChanged):
            sources.extract_national("gb", definition("# to # and # to #"), [{}],
                                     html("15 March to 15 June and 16 March to 15 June"))

    def test_refresh_withdraw_retry_and_recover(self):
        pins = json.loads((sources.DATA.parent / "source-fingerprints.json").read_bytes())
        data = json.loads(bundled["europe-rules.json"])
        waters = json.loads(bundled["catalog.json"])["waters"]
        # Exercise the numeric parser with a synthetic source independent of the live authority list.
        url = "https://example.test/size"
        data["sources"]["gbsize"] = dict(data["sources"]["cz11"], url=url)
        data["entries"].append(dict(data["entries"][0], source="gbsize", species=["Esox lucius"]))
        fixture = dict(bundled, **{"europe-rules.json": json.dumps(data)})
        tracked_url = data["sources"]["sk"]["url"]
        keys = {row["url"]: key for key, row in data["sources"].items()}
        config = json.loads(sources.DATA.read_bytes())
        config["sources"] = {"gbsize": definition("Each day you can only take from rivers: # pike (up to #cm)")}
        documents = {w["source"]: ris(w, 56, 85) for w in waters} | {url: change_size(2, 70)}

        def fetch(target):
            value = documents[target]
            if isinstance(value, Exception):
                raise value
            return value

        def fingerprints(target):
            return "changed" if target == tracked_url else pins[keys[target]]

        def refresh(previous, when):
            return job["refresh_rules"](fixture, previous, when, fetch, fingerprints)

        with tempfile.TemporaryDirectory() as folder:
            config_file = Path(folder) / "rule-imports.json"
            config_file.write_text(json.dumps(config))
            (config_file.parent / "source-fingerprints.json").write_text(json.dumps(pins))
            with patch.dict(job["refresh_rules"].__globals__, {"DATA": config_file}):
                first, issues = refresh({}, day)
                self.assertTrue(any(e["source"] == "sk" for e in issues))
                rules = json.loads(first["europe-rules.json"])
                imported = next(r for r in rules["entries"] if r["source"] == "gbsize")
                self.assertEqual((imported["daily"], imported["maxCm"]), (2, 70))
                self.assertEqual(rules["sources"]["sk"]["reviewBy"], "2026-11-25")
                self.assertEqual(rules["sources"]["gbsize"]["checked"], day.isoformat())
                self.assertEqual(json.loads(first["catalog.json"])["waters"][0]["datedRules"]["pike"][0]["maxCm"], 85)
                self.assertEqual(refresh(first, day)[0], first)
                for target in documents:
                    documents[target] = OSError("offline")
                retry, _ = refresh(first, date(2026, 11, 27))
                self.assertEqual(retry, first)
                documents[url] = html(pike_text + " except on weekends")
                stale, warnings = refresh(first, date(2026, 11, 28))
                self.assertTrue(any(e["source"] == "gbsize" for e in warnings))
                self.assertEqual(json.loads(stale["europe-rules.json"])["sources"]["gbsize"]["reviewBy"], "2026-11-27")
                documents[url] = change_size(1, 73)
                restored, _ = refresh(stale, date(2026, 11, 30))
                self.assertEqual(json.loads(restored["europe-rules.json"])["sources"]["gbsize"]["checked"], "2026-11-30")
                self.assertEqual([r.get("validUntil") for r in rules["entries"] if r["source"] == "atl26"],
                                 [r.get("validUntil") for r in data["entries"] if r["source"] == "atl26"])

    def test_publisher_rejects_substituted_rule_output_and_packs_verified_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            # A pre-hours atlas lets this historical rules fixture supply the newest edition date.
            previous = release["bundled"]()
            previous["cz"].pop("fishingHours", None)
            (folder / "atlas.json.gz").write_bytes(gzip.compress(release["encode"](previous)))
            release["build"](folder, folder, day.isoformat(), False)
            rule_data = dict(bundled)
            rules = json.loads(rule_data["europe-rules.json"])
            rules["updated"] = day.isoformat()
            rule_data["europe-rules.json"] = json.dumps(rules)
            candidate = folder / "rules.json"
            candidate.write_bytes(release["encode"](rule_data))
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                job["apply"](folder, candidate, "0" * 64)
            job["apply"](folder, candidate, sha256(candidate.read_bytes()).hexdigest())
            atlas = json.loads(gzip.decompress((folder / "atlas.json.gz").read_bytes()))
            self.assertEqual(atlas["anglingRules"], rule_data)
            self.assertEqual(json.loads((folder / "manifest.json").read_bytes())["asOf"], day.isoformat())


if __name__ == "__main__":
    unittest.main()
