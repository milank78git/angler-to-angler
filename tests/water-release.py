"""Exercise the same release builder as the daily workflow, including isolated failures."""
from datetime import date, timedelta
import gzip
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
release = runpy.run_path(str(root / "scripts/water-release.py"))
build = release["build"]


class WaterReleaseTest(unittest.TestCase):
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
        edition, species = hours["collect_conditions"]({"42": water, "7": other}, start, fetch)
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
        _, edition = conditions["collect_conditions"]({"42": water, "7": other}, start, fetch)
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
