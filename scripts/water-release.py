"""Build deterministic atlas releases. Reuse the last successful edition of an unavailable source."""
import argparse
from datetime import date
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "app/src/main/assets"


def read(path):
    return json.loads(path.read_bytes())


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()


def bundled():
    return {"format": 1, "cz": read(ASSETS / "czech-waters.json"), "shapes": read(ASSETS / "czech-water-shapes.json"),
            "europe": read(ASSETS / "europe-waters.json"), "sources": read(ASSETS / "water-sources.json")}


def registry(atlas):
    rows = [[w["id"], w["name"] + " · " + re.sub(r"^(\d{3})(\d{3})(?=/|$)", r"\1 \2", w["number"]), "Europe/Prague"]
            for w in atlas["cz"]["waters"] if w["id"] not in ("CZ:401001", "CZ:401009")]
    for provider, edition in atlas["europe"].items():
        meta = atlas["sources"]["providers"][provider]
        for w in edition["waters"]:
            rows.append([meta["country"] + ":" + provider + ":" + w["code"], w["name"] +
                         (" · " + w["number"] if w.get("number") else ""), meta["zone"]])
    if not rows or len({row[0] for row in rows}) != len(rows):
        raise ValueError("Empty directory or duplicate identity")
    return sorted(rows)


def validate_size(rows, previous):
    # A valid-looking partial export should retain the last edition until its scope is reviewed.
    if not rows or (len(previous) >= 20 and len(rows) < 0.75 * len(previous)):
        raise ValueError("Unexpectedly incomplete source edition")


def run_import(script, *args):
    result = subprocess.run([sys.executable, str(ROOT / "scripts" / script), *map(str, args)],
                            stderr=subprocess.PIPE, text=True)
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    result.check_returncode()


def source_failure(key, error, edition, stamp, warnings, failures):
    """Only an importer's explicit network exit may reuse a valid previous edition."""
    reason = (error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) and error.stderr else str(error))
    if isinstance(error, subprocess.CalledProcessError) and error.returncode == 75:
        try:
            validator = runpy.run_path(str(ROOT / "scripts/validate-atlas.py"))
            validator["validate_edition"](edition, czech=key == "CZ")
            if date.fromisoformat(edition["asOf"]) > date.fromisoformat(stamp):
                raise ValueError("Future source edition")
            identity = "id" if key == "CZ" else "code"
            if len({row[identity] for row in edition["waters"]}) != len(edition["waters"]):
                raise ValueError("Duplicate source identity")
        except (ValueError, KeyError, TypeError, AttributeError) as invalid:
            reason = f"Source unavailable and no usable previous edition: {invalid}"
        else:
            warnings.append(f'{key}: Source unavailable; keeping {len(edition["waters"])} waters '
                            f'from {edition["asOf"]}. {reason}')
            return
    failures.append(key + ": " + reason)


def report_sources(cache):
    """Fail closed on missing reports; warnings never suppress real import failures."""
    sections = []
    status = 0
    for filename, level, title in (("source-warnings.txt", "warning", "Retained water editions"),
                                   ("failed-sources.txt", "error", "Water source errors")):
        content = (cache / filename).read_text()
        if not content.strip():
            continue
        sections.append("### " + title + "\n\n" + content + "\n")
        for line in content.splitlines():
            # Source errors are data, not GitHub workflow command syntax.
            escaped = line.replace("%", "%25").replace("\r", "%0D")
            print(f"::{level}::{escaped}")
        if level == "error":
            status = 1
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as report:
            report.write("## Water source update\n\n" + ("\n".join(sections) or "All water sources completed.\n"))
    return status


def build(output, cache, stamp, refresh):
    output.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    previous = output / "atlas.json.gz"
    atlas = json.loads(gzip.decompress(previous.read_bytes())) if previous.exists() else bundled()
    sources = read(ASSETS / "water-sources.json")
    # Additional providers are distributed as data. A new country does not require a new APK.
    sources["providers"].update(read(ROOT / "data/europe/water-providers.json"))
    members = read(ROOT / "data/europe/places.json")
    if any(meta["country"] not in members for meta in sources["providers"].values()):
        raise ValueError("Water provider outside the EU atlas")
    # A new provider can fall back to a checked-in edition during its first outage.
    baseline = read(ASSETS / "europe-waters.json")
    atlas["europe"] = {**baseline, **atlas["europe"]}
    warnings = []
    failures = []
    if refresh:
        try:
            staged = cache / "cz-edition"
            run_import("import-czech-waters.py", cache / "cz", "--download", "--as-of", stamp, "--output", staged)
            new = read(staged / "czech-waters.json")
            shapes = read(staged / "czech-water-shapes.json")
            validate_size(new["waters"], atlas["cz"]["waters"])
            if (new["waters"] != atlas["cz"]["waters"] or shapes != atlas["shapes"]
                    or new.get("fishingHours") != atlas["cz"].get("fishingHours")
                    or new.get("methodRules") != atlas["cz"].get("methodRules")
                    or new.get("speciesRules") != atlas["cz"].get("speciesRules")):
                atlas["cz"], atlas["shapes"] = new, shapes
        except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as err:
            source_failure("CZ", err, atlas.get("cz"), stamp, warnings, failures)
        for key in sources["providers"]:
            try:
                path = cache / (key + ".json")
                extra = []
                if key == "FVO" and key in atlas["europe"]:
                    reference = cache / "previous-FVO.json"
                    reference.write_bytes(encode(atlas["europe"][key]))
                    extra = ["--previous", reference]
                run_import("import-europe-waters.py", key, path, "--as-of", stamp, *extra)
                new = read(path)
                old = atlas["europe"].get(key, {}).get("waters", [])
                validate_size(new["waters"], old)
                if new["waters"] != old:
                    atlas["europe"][key] = new
            except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as err:
                source_failure(key, err, atlas["europe"].get(key), stamp, warnings, failures)
    atlas["europe"] = {k: atlas["europe"][k] for k in sources["providers"] if k in atlas["europe"]}
    sources["providers"] = {k: sources["providers"][k] for k in atlas["europe"]}
    atlas["sources"] = sources
    atlas["anglingRules"] = {name: (ASSETS / name).read_text() for name in ("catalog.json", "europe-rules.json")}
    write_edition(atlas, output, cache)
    for name, rows in (("source-warnings.txt", warnings), ("failed-sources.txt", failures)):
        (cache / name).write_text("".join(row + "\n" for row in rows), encoding="utf-8")
    return report_sources(cache)


def edition_date(atlas):
    waters = [atlas["cz"], *atlas["europe"].values()]
    rules = json.loads(atlas["anglingRules"]["europe-rules.json"])
    hours = atlas["cz"].get("fishingHours", {})
    methods = atlas["cz"].get("methodRules", {})
    return max([edition["asOf"] for edition in waters] + [hours.get("asOf", ""), methods.get("asOf", ""), rules.get("updated", "")])


def write_edition(atlas, output, cache):
    """Use the same deterministic encoding and manifest for water and rule changes."""
    raw = encode(atlas)
    if len(raw) > 48 * 1024 * 1024:
        raise ValueError("Atlas exceeds mobile unpacking limit")
    pack = gzip.compress(raw, compresslevel=9, mtime=0)
    if len(pack) > 16 * 1024 * 1024:
        raise ValueError("Atlas exceeds mobile download limit")
    keys = encode(registry(atlas))
    (output / "atlas.json.gz").write_bytes(pack)
    (output / "registry.json").write_bytes(keys)
    manifest = {"format": 1, "asOf": edition_date(atlas), "bytes": len(pack), "unpacked": len(raw),
                "sha256": hashlib.sha256(pack).hexdigest(), "registrySha256": hashlib.sha256(keys).hexdigest()}
    (cache / "manifest.json").write_bytes(encode(manifest))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("output", type=Path)
    p.add_argument("cache", type=Path)
    p.add_argument("--refresh", action="store_true")
    p.add_argument("--as-of", type=date.fromisoformat, required=True)
    args = p.parse_args()
    sys.exit(build(args.output, args.cache, args.as_of.isoformat(), args.refresh))
