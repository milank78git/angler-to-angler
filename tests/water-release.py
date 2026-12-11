"""Exercise the same release builder as the daily workflow, including isolated failures."""
from datetime import date, timedelta
from contextlib import redirect_stdout
from copy import deepcopy
import gzip
import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
release = runpy.run_path(str(root / "scripts/water-release.py"))
build = release["build"]


class WaterReleaseTest(unittest.TestCase):
    def setUp(self):
        # Expected error annotations belong to fixtures, not to the CI run's annotations.
        self.enterContext(redirect_stdout(io.StringIO()))
        self.enterContext(patch.dict(os.environ, GITHUB_STEP_SUMMARY=""))

    def published(self, output, cache):
        """A complete previous publication, including providers added after the APK baseline."""
        atlas = release["bundled"]()
        extra = release["read"](root / "data/europe/water-providers.json")
        for key in extra:
            atlas["europe"].setdefault(key, {"asOf": "2026-11-24", "waters": [
                {"code": "retained", "name": "Previously published water"}]})
        output.mkdir()
        (output / "atlas.json.gz").write_bytes(gzip.compress(release["encode"](atlas)))
        self.assertEqual(build(output, cache, "2026-12-11", False), 0)
        return json.loads(gzip.decompress((output / "atlas.json.gz").read_bytes()))

    @staticmethod
    def unavailable(*args):
        raise subprocess.CalledProcessError(75, list(map(str, args)))

    def test_network_fallback_is_warning_and_other_sources_still_update(self):
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()) as log:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            before = self.published(output, cache)
            def download(script, *args):
                if args[0] != "IFI":
                    self.unavailable(script, *args)
                edition = deepcopy(before["europe"]["IFI"])
                edition["waters"][0]["name"] = "Updated Irish water"
                edition["asOf"] = "2026-12-11"
                args[1].write_text(json.dumps(edition))
            with patch.dict(build.__globals__, run_import=download):
                self.assertEqual(build(output, cache, "2026-12-11", True), 0)
            after = json.loads(gzip.decompress((output / "atlas.json.gz").read_bytes()))
            self.assertEqual(after["europe"]["AGE"], before["europe"]["AGE"])
            self.assertEqual(after["cz"], before["cz"])
            self.assertEqual(after["europe"]["IFI"]["waters"][0]["name"], "Updated Irish water")
            self.assertEqual((cache / "failed-sources.txt").read_text(), "")
            self.assertIn("AGE: Source unavailable; keeping 295 waters from 2026-11-24", log.getvalue())
            self.assertNotIn("::error::", log.getvalue())
            (output / "manifest.json").write_bytes((cache / "manifest.json").read_bytes())
            runpy.run_path(str(root / "scripts/validate-atlas.py"))["validate"](output)

    def test_importer_and_local_io_failures_stay_fatal_despite_previous_data(self):
        for failure in (subprocess.CalledProcessError(1, ["importer"]), OSError("disk full")):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
                output, cache = Path(folder) / "out", Path(folder) / "cache"
                self.published(output, cache)
                visited = []
                def download(script, *args):
                    visited.append(args[0])
                    if args[0] == "AGE":
                        raise failure
                    self.unavailable(script, *args)
                with patch.dict(build.__globals__, run_import=download):
                    self.assertEqual(build(output, cache, "2026-12-11", True), 1)
                self.assertIn("PZW", visited)
                self.assertIn("AGE:", (cache / "failed-sources.txt").read_text())
                self.assertNotIn("AGE:", (cache / "source-warnings.txt").read_text())

    def test_unavailable_source_without_any_baseline_is_an_error(self):
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            # PZW has no bundled baseline and no previous publication in this fixture.
            with patch.dict(build.__globals__, run_import=self.unavailable):
                self.assertEqual(build(output, cache, "2026-12-11", True), 1)
            self.assertIn("PZW: Source unavailable and no usable previous edition", (cache / "failed-sources.txt").read_text())
            # AGE does have a reviewed bundled edition and remains a warning.
            self.assertIn("AGE:", (cache / "source-warnings.txt").read_text())

    def test_invalid_fallback_and_invalid_new_data_are_never_downgraded(self):
        for edition in (None, {}, {"asOf": "2026-11-24", "waters": []},
                        {"asOf": "2099-01-01", "waters": [{"code": "1", "name": "Future"}]},
                        {"asOf": "2026-11-24", "waters": [{"code": "1", "name": "Duplicate"}] * 2}):
            warnings, failures = [], []
            release["source_failure"]("AGE", subprocess.CalledProcessError(75, ["importer"]),
                                      edition, "2026-12-11", warnings, failures)
            self.assertFalse(warnings)
            self.assertEqual(len(failures), 1)
        for payload in ("invalid json", '{"asOf":"2026-12-11","waters":[]}'):
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
                output, cache = Path(folder) / "out", Path(folder) / "cache"
                self.published(output, cache)
                def download(script, *args):
                    if args[0] != "AGE":
                        self.unavailable(script, *args)
                    args[1].write_text(payload)
                with patch.dict(build.__globals__, run_import=download):
                    self.assertEqual(build(output, cache, "2026-12-11", True), 1)
                self.assertIn("AGE:", (cache / "failed-sources.txt").read_text())

    def test_artifact_report_cli_warns_but_fails_on_errors_or_missing_reports(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = Path(folder)
            warning = cache / "source-warnings.txt"
            failure = cache / "failed-sources.txt"
            warning.write_text("AGE: retained from 2026-11-24\n")
            failure.write_text("")
            def run():
                return subprocess.run([sys.executable, str(root / "scripts/report-water-sources.py"), folder],
                                      env={**os.environ, "GITHUB_STEP_SUMMARY": str(cache / "summary")},
                                      capture_output=True, text=True)
            accepted = run()
            self.assertEqual(accepted.returncode, 0)
            self.assertIn("::warning::AGE:", accepted.stdout)
            self.assertIn("2026-11-24", (cache / "summary").read_text())
            failure.write_text("PZW: no usable edition\n")
            rejected = run()
            self.assertEqual(rejected.returncode, 1)
            self.assertIn("::error::PZW:", rejected.stdout)
            failure.unlink()
            self.assertNotEqual(run().returncode, 0)

    def test_ris_hours_isolate_exceptions_and_never_extrapolate_dated_responses(self):
        hours = runpy.run_path(str(root / "scripts/water_hours.py"))
        start = date(2026, 3, 29)
        row = {"platny": True, "jeZakazano": False, "datumOd": "2026-01-01", "datumDo": "2026-10-31",
               "hodOd": "05:00", "hodDo": "12:00"}
        late = dict(row, hodOd="15:00", hodDo="24:00", poznamka="Main channel only")
        water, other = "CZ:401001", "CZ:CRS:7"
        queries = []
        def fetch(sid, day):
            queries.append((sid, day))
            if sid == "42":
                if day == start + timedelta(days=1):
                    return {"denniDobaLovu": [row], "kratkodobeHajeni": [{"platny": True}]}
                if day == start + timedelta(days=2):
                    raise OSError("Unreachable water")
                return {"denniDobaLovu": [row, late, row], "kratkodobeHajeni": [{"platny": False}]}
            if day == start:
                return {"denniDobaLovu": [row], "podminkaLovu": [
                    {"druhPodminkyLovu": {"id": 8}, "platny": True, "jeZakazano": True}]}
            if day == start + timedelta(days=1):
                return {"denniDobaLovu": [row, dict(late, hodDo="24:99")]}
            return {"denniDobaLovu": [dict(row, datumOd="2026-08-01"), late]}
        edition, species, _ = hours["collect_conditions"]({"42": water, "7": other}, start, fetch)
        self.assertEqual(len(set(queries)), 6)
        self.assertEqual(edition["byWater"], {
            water: {"2026-03-29": [["05:00","12:00"], ["15:00","24:00","Main channel only"]]},
            other: {"2026-03-31": [["15:00","24:00","Main channel only"]]},
        })
        validate = hours["validate_hours"]
        validate(edition, {water, other})
        with self.assertRaises(ValueError):
            validate(edition, {water})
        for day, windows in [("2026-04-01", [["05:00","12:00"]]), ("2026-03-29", [["broken","24:00"]])]:
            with self.assertRaises(ValueError):
                validate({"asOf": str(start), "byWater": {water: {day: windows}}}, {water})
        for invalid in [dict(row, jeZakazano=True), dict(row, datumDo="2026-03-28")]:
            self.assertEqual(hours["daily_windows"]({"denniDobaLovu": [invalid]}, start), [])

    def test_species_share_the_hours_request_and_deduplicate_verified_water_days(self):
        conditions = runpy.run_path(str(root / "scripts/water_hours.py"))
        start = date(2026, 12, 10)
        water, other = "CZ:401001", "CZ:CRS:7"
        labels = json.loads((root / "app/src/main/assets/fish-names-cs.json").read_bytes())
        row = {"druhRyby": {"popis": labels["Cyprinus carpio"]}, "datumOd": str(start), "datumDo": "2026-12-31",
               "platny": True, "jeHajen": False, "dolniMira": 42, "horniMira": 70}
        perch = dict(row, druhRyby={"popis": labels["Perca fluviatilis"]}, jeHajen=True)
        queries = []
        def fetch(sid, day):
            queries.append((sid, day))
            if day == start + timedelta(days=2):
                return {"miryAHajeni": [row], "kratkodobeHajeni": [{"platny": True}]}
            return {"miryAHajeni": [row, perch, dict(perch, dolniMira=35),
                                    dict(row, druhRyby={"popis": "Unidentified"}),
                                    dict(row, platny=False)]}
        _, edition, _ = conditions["collect_conditions"]({"42": water, "7": other}, start, fetch)
        self.assertEqual(len(queries), len(set(queries)))
        self.assertEqual(len(queries), 6)
        days = {str(start): 0, "2026-12-11": 0}
        self.assertEqual(edition["byWater"], {water: days, other: days})
        self.assertEqual(edition["tables"], [{"Cyprinus carpio": {"closed": False, "minCm": 42, "maxCm": 70}}])
        validate = conditions["validate_species"]
        validate(edition, {water, other})
        for refs in [{water: {"2026-12-13": 0}}, {water: {str(start): -1}}, {"CZ:MRS:unknown": days}]:
            with self.assertRaises(ValueError):
                validate(dict(edition, byWater=refs), {water, other})
        with self.assertRaises(ValueError):
            validate(dict(edition, tables=[{"Cyprinus carpio": {"closed": True, "minCm": 60, "maxCm": 50}}]), {water, other})

    def test_methods_preserve_qualifications_and_reject_ambiguous_permissions(self):
        conditions = runpy.run_path(str(root / "scripts/water_hours.py"))
        start = date(2026, 12, 11)
        schema = json.loads((root / "data/waters/cz-provider-schema.json").read_bytes())["methodGroups"]
        def row(group, identity, **extra):
            spec = schema[group]
            return {"platny": True, "jeZakazano": False, "datumOd": "2026-01-01", "datumDo": "2026-12-31",
                    spec["kind"]: {"id": identity, "popis": spec["values"][str(identity)][1]}, **extra}
        boat = row("podminkaLovu", 2)
        spinning = row("rybolovnaTechnika", 7, povolenyPocetUdic=1, pouzitaSestava="One rod", povolenaNastraha="Artificial bait")
        trolling = row("rybolovnaTechnika", 2, poznamka="Main channel only")
        data = {"podminkaLovu": [boat, row("podminkaLovu", 7, jeZakazano=True)],
                "rybolovnaTechnika": [spinning, trolling]}
        parse = conditions["daily_methods"]
        self.assertEqual(parse(data, start), {
            "boat": {"status": "allowed"}, "bait_delivery": {"status": "prohibited"},
            "spinning": {"status": "conditional", "rods": 1, "gear": "One rod", "bait": "Artificial bait"},
            "trolling": {"status": "conditional", "note": "Main channel only"}})
        for invalid in [dict(boat, jeZakazano=None), dict(boat, jeZakazano="false"), dict(boat, platny=None),
                        dict(boat, datumOd="2027-01-01"), dict(boat, datumDo="2026-12-10"),
                        dict(boat, unknownRestriction=True), dict(boat, poznamka=42),
                        dict(boat, druhPodminkyLovu={"id": 2, "popis": "Changed meaning"})]:
            self.assertNotIn("boat", parse(dict(data, podminkaLovu=[invalid]), start))
        self.assertNotIn("spinning", parse(dict(data, rybolovnaTechnika=[spinning, dict(spinning, jeZakazano=True)]), start))
        self.assertEqual(parse({}, start), {})
        self.assertEqual(parse(dict(data, kratkodobeHajeni=[{"platny": True}]), start), {})
        # A missing boat decision cannot be inferred from permission to take bait out.
        self.assertNotIn("boat", parse({"podminkaLovu": [row("podminkaLovu", 7)]}, start))

    def test_real_ris_method_qualifications_and_definitions_survive_publication(self):
        conditions = runpy.run_path(str(root / "scripts/water_hours.py"))
        day = date(2026, 12, 11)
        fixtures = root / "tests/fixtures/ris-conditions"
        cidlina = json.loads((fixtures / "cidlina-7-2026-12-11.json").read_bytes())
        kamilov = json.loads((fixtures / "kamilovsky-2026-12-11.json").read_bytes())
        _, _, edition = conditions["collect_conditions"](
            {"1": "CZ:CRS:1", "2": "CZ:CRS:2"}, day,
            lambda sid, requested: {"1": cidlina, "2": kamilov}[sid])
        conditions["validate_methods"](edition, {"CZ:CRS:1", "CZ:CRS:2"})
        first = edition["tables"][edition["byWater"]["CZ:CRS:1"][str(day)]]
        second = edition["tables"][edition["byWater"]["CZ:CRS:2"][str(day)]]
        self.assertEqual(first["spinning"]["status"], "conditional")
        spinning = next(row for row in cidlina["rybolovnaTechnika"] if row["druhRybolovneTech"]["id"] == 7)
        self.assertEqual(first["spinning"]["gear"], " ".join(spinning["pouzitaSestava"].split()))
        original = next(row for row in kamilov["rybolovnaTechnika"] if row["druhRybolovneTech"]["id"] == 1)
        self.assertNotIn("pouzitaSestava", original)
        self.assertEqual(second["net"]["description"], " ".join(original["druhRybolovneTech"]["poznamka"].split()))
        self.assertIn("1 m2", second["net"]["description"])
        self.assertIn("nekombinuje", second["net"]["description"])
        self.assertEqual(second["net"]["status"], "conditional")
        # Every unstructured qualification is significant, regardless of its language or keywords.
        parse = conditions["daily_methods"]
        for field in ("poznamka", "pouzitaSestava", "povolenaNastraha"):
            row = {k: v for k, v in original.items() if k != "povolenaNastraha"}
            row[field] = "Section A / area B / zone C"
            self.assertEqual(parse({"rybolovnaTechnika": [row]}, day)["net"]["status"], "conditional")
        # The standard method definition alone is retained without inventing a local restriction.
        plain = {k: v for k, v in original.items() if k != "povolenaNastraha"}
        self.assertEqual(parse({"rybolovnaTechnika": [plain]}, day)["net"]["status"], "allowed")
        plain["druhRybolovneTech"] = dict(plain["druhRybolovneTech"], poznamka=42)
        self.assertNotIn("net", parse({"rybolovnaTechnika": [plain]}, day))

    def test_methods_share_requests_isolate_bad_groups_and_validate_exact_days(self):
        conditions = runpy.run_path(str(root / "scripts/water_hours.py"))
        start = date(2026, 12, 11)
        label = json.loads((root / "data/waters/cz-provider-schema.json").read_bytes())["methodGroups"]["podminkaLovu"]["values"]["2"][1]
        row = {"platny": True, "jeZakazano": False, "datumOd": "2026-01-01", "datumDo": "2026-12-31",
               "druhPodminkyLovu": {"id": 2, "popis": label}}
        calls = []
        def fetch(sid, day):
            calls.append((sid, day))
            if sid == "7":
                raise OSError("Offline source")
            if day == start + timedelta(days=2):
                return {"kratkodobeHajeni": [{"platny": True}]}
            # Species failure must not discard an independently valid method group.
            return {"podminkaLovu": [row], "miryAHajeni": None}
        _, _, edition = conditions["collect_conditions"]({"42": "CZ:401001", "7": "CZ:401009"}, start, fetch)
        self.assertEqual(len(calls), 6)
        self.assertEqual(len(set(calls)), 6)
        self.assertEqual(edition["tables"], [{"boat": {"status": "allowed"}}])
        self.assertEqual(edition["byWater"], {"CZ:401001": {"2026-12-11": 0, "2026-12-12": 0}})
        validate = conditions["validate_methods"]
        validate(edition, {"CZ:401001"})
        for table in [{"unknown": {"status": "allowed"}}, {"boat": {"status": "conditional"}},
                      {"boat": {"status": "allowed", "note": "Only one section"}},
                      {"spinning": {"status": "allowed", "gear": "Only one section"}},
                      {"spinning": {"status": "allowed", "bait": "Only in section A"}},
                      {"net": {"status": "allowed", "description": 42}},
                      {"boat": {"status": "allowed", "rods": True}}]:
            with self.assertRaises(ValueError):
                validate(dict(edition, tables=[table]), {"CZ:401001"})
        for refs in [{"CZ:401001": {"2026-12-14": 0}}, {"CZ:401001": {"2026-12-11": True}},
                     {"CZ:401001": {"2026-12-11": 1}}, {"CZ:MRS:7": {"2026-12-11": 0}}]:
            with self.assertRaises(ValueError):
                validate(dict(edition, byWater=refs), {"CZ:401001"})

    def test_methods_only_update_and_withdrawal_reach_offline_archive(self):
        with tempfile.TemporaryDirectory() as folder:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            bundled = release["bundled"]()
            day = "2026-12-11"
            methods = {"asOf": day, "byWater": {"CZ:401001": {day: 0}}, "tables": [{"boat": {"status": "allowed"}}]}
            def download(script, *args):
                if script != "import-czech-waters.py":
                    raise OSError("Offline test provider")
                stage = args[-1]
                stage.mkdir(exist_ok=True)
                (stage / "czech-waters.json").write_text(json.dumps(dict(bundled["cz"], methodRules=methods)))
                (stage / "czech-water-shapes.json").write_text(json.dumps(bundled["shapes"]))
            validate = runpy.run_path(str(root / "scripts/validate-atlas.py"))["validate"]
            with patch.dict(build.__globals__, {"run_import": download}):
                build(output, cache, day, True)
                def accepted():
                    (output / "manifest.json").write_bytes((cache / "manifest.json").read_bytes())
                    return validate(output)["cz"]["methodRules"]
                self.assertEqual(accepted(), methods)
                checksum = json.loads((output / "manifest.json").read_bytes())["sha256"]
                methods["byWater"].clear()
                methods["tables"].clear()
                build(output, cache, day, True)
                self.assertEqual(accepted(), methods)
                self.assertNotEqual(json.loads((output / "manifest.json").read_bytes())["sha256"], checksum)

    def test_hours_only_change_and_withdrawal_reach_the_validated_mobile_archive(self):
        with tempfile.TemporaryDirectory() as folder:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            bundled = release["bundled"]()
            day = "2026-03-29"
            hours = {"asOf": day, "byWater": {"CZ:401001": {day: [["04:00", "24:00"]]}}}
            def download(script, *args):
                if script != "import-czech-waters.py":
                    raise OSError("Offline test provider")
                stage = args[-1]
                stage.mkdir(exist_ok=True)
                cz = dict(bundled["cz"], fishingHours=hours)
                (stage / "czech-waters.json").write_text(json.dumps(cz))
                (stage / "czech-water-shapes.json").write_text(json.dumps(bundled["shapes"]))
            validate = runpy.run_path(str(root / "scripts/validate-atlas.py"))["validate"]
            with patch.dict(build.__globals__, {"run_import": download}):
                build(output, cache, day, True)
                def accepted():
                    (output / "manifest.json").write_bytes((cache / "manifest.json").read_bytes())
                    return validate(output)["cz"]["fishingHours"]
                self.assertEqual(accepted(), hours)
                checksum = json.loads((output / "manifest.json").read_bytes())["sha256"]
                registry = (output / "registry.json").read_bytes()
                hours["byWater"].clear()
                build(output, cache, day, True)
                self.assertEqual(accepted(), hours)
                self.assertNotEqual(json.loads((output / "manifest.json").read_bytes())["sha256"], checksum)
                self.assertEqual((output / "registry.json").read_bytes(), registry)

    def test_swedish_identity_survives_renames_moves_and_duplicate_reference_points(self):
        identify = runpy.run_path(str(root / "scripts/swedish_water_ids.py"))["identify"]
        old = [{"code":"legacy", "name":"River", "points":[[14, 60]]}]
        renamed = {"name":"New river name", "points":[[14, 60]]}
        edition = identify([renamed, renamed], old)
        self.assertEqual(edition, [dict(renamed, code="legacy")])
        moved = {"name":"New river name", "points":[[14.01, 60]]}
        other = {"name":"Another area", "points":[[15, 60]]}
        updated = identify([moved, other], edition)
        self.assertEqual(updated[0]["code"], "legacy")
        self.assertEqual(identify([other, moved], updated), list(reversed(updated)))

    def test_one_area_keeps_its_id_when_only_one_of_its_markers_moves(self):
        identify = runpy.run_path(str(root / "scripts/swedish_water_ids.py"))["identify"]
        old = [{"code":"legacy", "name":"River", "points":[[14, 60], [14.1,60]]}]
        rows = [{"name":"River", "points":[point]} for point in [[14,60],[14.11,60]]]
        self.assertEqual(identify(rows, old), [dict(old[0], points=[[14,60],[14.11,60]])])

    def test_offline_rebuild_and_partial_upstream_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            build(output, cache, "2026-11-24", False)
            archive = output / "atlas.json.gz"
            first = archive.read_bytes()
            validate = runpy.run_path(str(root / "scripts/validate-atlas.py"))["validate"]
            import shutil
            shutil.copyfile(cache / "manifest.json", output / "manifest.json")
            validate(output)
            archived_registry = (output / "registry.json").read_bytes()
            (output / "registry.json").write_bytes(b"[]")
            with self.assertRaises(ValueError):
                validate(output)
            (output / "registry.json").write_bytes(archived_registry)
            malicious = json.loads(gzip.decompress(first))
            malicious["anglingRules"]["catalog.json"] = "{}"
            archive.write_bytes(gzip.compress(json.dumps(malicious).encode()))
            with self.assertRaisesRegex(ValueError, "Unapproved rules"):
                validate(output)
            archive.write_bytes(first)
            base = json.loads(gzip.decompress(first))
            build(output, cache, "2026-11-25", False)
            self.assertEqual(archive.read_bytes(), first)
            def import_one(script, *args):
                if args[0] != "IFI":
                    raise OSError("test upstream unavailable")
                edition = base["europe"]["IFI"]
                edition["waters"][0]["name"] += " changed"
                edition["asOf"] = "2026-11-25"
                args[1].write_text(json.dumps(edition))
            with patch.dict(build.__globals__, {"run_import": import_one}):
                build(output, cache, "2026-11-25", True)
            updated = json.loads(gzip.decompress(archive.read_bytes()))
            self.assertEqual(updated, base)
            self.assertNotEqual(archive.read_bytes(), first)
            self.assertIn("SRZ:", (cache / "failed-sources.txt").read_text())
            self.assertEqual(release["read"](cache / "manifest.json")["bytes"], archive.stat().st_size)
            targets = release["read"](output / "registry.json")
            self.assertEqual(len({row[0] for row in targets}), len(targets))
            self.assertTrue(any("changed" in row[1] for row in targets))

    def test_previous_signed_atlas_cannot_restore_removed_countries(self):
        with tempfile.TemporaryDirectory() as folder:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            output.mkdir()
            previous = release["bundled"]()
            for provider, country in (("DAERA", "GB"), ("ZH", "CH")):
                previous["sources"]["providers"][provider] = {"country":country, "zone":"UTC"}
                previous["europe"][provider] = {"asOf":"2026-11-24", "waters":[{"code":"old", "name":"Older record"}]}
            (output / "atlas.json.gz").write_bytes(gzip.compress(release["encode"](previous)))
            build(output, cache, "2026-11-29", False)
            rebuilt = json.loads(gzip.decompress((output / "atlas.json.gz").read_bytes()))
            for provider in ("ZH", "DAERA"):
                self.assertNotIn(provider, rebuilt["europe"])
                self.assertNotIn(provider, rebuilt["sources"]["providers"])
            keys = {r[0] for r in release["read"](output / "registry.json")}
            self.assertIn("IE:IFI:1", keys)
            self.assertFalse(any(k.startswith(("GB:", "CH:")) for k in keys))

    def test_new_provider_is_announced_only_after_its_first_complete_import(self):
        with tempfile.TemporaryDirectory() as folder:
            output, cache = Path(folder) / "out", Path(folder) / "cache"
            def refresh(script, provider, *args):
                if provider != "CYL":
                    raise OSError("offline")
                args[0].write_text(json.dumps({"asOf":"2026-11-24","waters":[
                    {"code":"42","number":"AV-1","name":"Aravalle","lines":[[[-5.59,40.3],[-5.58,40.31]]]}
                ]}))
            with patch.dict(build.__globals__, {"run_import": refresh}):
                build(output, cache, "2026-11-24", True)
            atlas = json.loads(gzip.decompress((output / "atlas.json.gz").read_bytes()))
            self.assertIn("CYL", atlas["sources"]["providers"])
            self.assertNotIn("ZH", atlas["sources"]["providers"])
            self.assertIn(["ES:CYL:42","Aravalle · AV-1","Europe/Madrid"],release["read"](output / "registry.json"))
            def unavailable(*args):
                raise OSError("offline")
            with patch.dict(build.__globals__, {"run_import": unavailable}):
                build(output, cache, "2026-11-25", True)
            self.assertEqual(atlas,json.loads(gzip.decompress((output / "atlas.json.gz").read_bytes())))


if __name__ == "__main__":
    unittest.main()
