"""Refresh official fishing rules and seal their exact bytes into the validated water edition."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import date, timedelta
import hashlib
from http.client import HTTPException, IncompleteRead, RemoteDisconnected
import json
import os
from pathlib import Path
import runpy
import socket
import sys
from urllib.error import HTTPError, URLError

from rule_sources import DATA, SourceChanged, extract_national, fetch_html, local_records, published_rules, source_error

SCRIPTS = Path(__file__).resolve().parent
validate = runpy.run_path(str(SCRIPTS / "validate-atlas.py"))["validate"]
release = runpy.run_path(str(SCRIPTS / "water-release.py"))
monitor = runpy.run_path(str(SCRIPTS / "review-field-guide.py"))
encode = release["encode"]


def unavailable(error):
    """Only transport failures and retryable HTTP responses can downgrade to a warning."""
    if isinstance(error, HTTPError):
        return error.code in {408, 425, 429, 500, 502, 503, 504}
    if isinstance(error, URLError):
        return unavailable(error.reason)
    return isinstance(error, (TimeoutError, ConnectionError, socket.gaierror, IncompleteRead, RemoteDisconnected))


def current_period(start, end, day):
    """Accept only explicit, well-formed dates covering the refresh day."""
    try:
        return date.fromisoformat(start) <= day <= date.fromisoformat(end)
    except (TypeError, ValueError):
        return False


def national_fallback(source, rows, day):
    """An expired review or effective period cannot make a failed source update successful."""
    return bool(rows) and current_period(source.get("checked"), source.get("reviewBy"), day) and all(
        current_period(row.get("validFrom", source.get("checked")),
                       row.get("validUntil", source.get("reviewBy")), day) for row in rows)


def local_fallback(water, catalog, species, day):
    """Require a retained, current decision for every tracked local species."""
    history = water.get("datedRules", {})
    return (current_period(catalog.get("from"), catalog.get("until"), day)
            and current_period(water.get("risSince"), catalog.get("until"), day)
            and all(sum(current_period(row.get("from"), row.get("until"), day)
                        for row in history.get(key, [])) == 1 for key in species))


def source_issue(key, error, retained=False):
    """Keep diagnostics structured so errors cannot be confused with usable fallback warnings."""
    warning = retained and unavailable(error)
    reason = source_error(error)
    if warning:
        reason = "Source unavailable; retaining current reviewed rules. " + reason
    return {"source": key, "level": "warning" if warning else "error", "reason": reason}


def refresh_rules(bundled, previous, day, fetch=fetch_html, fingerprint=monitor["fingerprint"]):
    config = json.loads(DATA.read_bytes())
    pins = json.loads((DATA.parent / "source-fingerprints.json").read_bytes())
    rules = json.loads(bundled["europe-rules.json"])
    prior = json.loads(previous.get("europe-rules.json", "{}"))
    catalog = json.loads(bundled["catalog.json"])
    prior_waters = {w["id"]: w for w in json.loads(previous.get("catalog.json", "{}")).get("waters", [])}
    issues = []
    groups = {k: [r for r in rules["entries"] if r["source"] == k] for k in rules["sources"]}

    def source_update(item):
        key, base = item
        original = groups[key]
        adapter = config["sources"].get(key)
        pin = pins.get(key)
        if not adapter and (not pin or base.get("manualReview")):
            return key, base, original, None
        baseline = hashlib.sha256(encode([base, original, adapter, pin])).hexdigest()
        old = prior.get("sources", {}).get(key, {})
        if old.get("importBase") == baseline:
            old_rows = [r for r in prior["entries"] if r["source"] == key]
        else:
            old, old_rows = dict(base, importBase=baseline), original
        try:
            if adapter:
                rows = extract_national(key, adapter, original, fetch(base["url"]))
            else:
                observed = fingerprint(base["url"])
                if observed != pin:
                    raise SourceChanged("Changed source without an unambiguous mapping")
        except (OSError, HTTPException) as error:
            return key, old, old_rows, source_issue(key, error, national_fallback(old, old_rows, day))
        except Exception as error:
            # Isolate a publisher's unreadable or ambiguous article from other workers.
            end = min(old["reviewBy"], (day - timedelta(days=1)).isoformat())
            return key, dict(old, reviewBy=end), old_rows, source_issue(key, error)

        if adapter:
            source = dict(old)
            if rows != old_rows or source["reviewBy"] < day.isoformat():
                source["checked"] = day.isoformat()
            if rows != old_rows or source["reviewBy"] <= (day + timedelta(days=7)).isoformat():
                source["reviewBy"] = (day + timedelta(days=21)).isoformat()
            return key, source, rows, None
        restored = dict(base, importBase=baseline)
        restored["checked"] = day.isoformat() if old["reviewBy"] != base["reviewBy"] else old["checked"]
        return key, restored, original, None

    with ThreadPoolExecutor(max_workers=6) as pool:
        for key, source, rows, error in pool.map(source_update, rules["sources"].items()):
            rules["sources"][key] = source
            groups[key] = rows
            if error:
                issues.append(error)
    rules["entries"] = [row for group in groups.values() for row in group]

    for water in catalog["waters"]:
        baseline = hashlib.sha256(encode([water, config["risSpecies"]])).hexdigest()
        old = prior_waters.get(water["id"], {})
        if old.get("risBase") == baseline and old.get("risSince"):
            water["datedRules"] = deepcopy(old.get("datedRules", {}))
            water["risSince"] = old.get("risSince")
        water["risBase"] = baseline
        try:
            records, rejected = local_records(fetch(water["source"]), water, config["risSpecies"])
        except (OSError, HTTPException) as error:
            retained = local_fallback(water, catalog, set(config["risSpecies"].values()), day)
            issues.append(source_issue(water["id"], error, retained))
            continue
        except Exception as error:
            # An ambiguous document withdraws only this water's current RIS rules.
            records = {}
            issues.append(source_issue(water["id"], error))
        else:
            issues.extend(source_issue(f'{water["id"]}/{species}', reason) for species, reason in rejected.items())
        water["risSince"] = water.get("risSince") or day.isoformat()
        history = water.setdefault("datedRules", {})
        for species in set(config["risSpecies"].values()) | history.keys():
            # Close historical periods for absent, rejected or replaced current records.
            current = records.get(species)
            retained = []
            for period in history.get(species, []):
                if current and period["from"] >= current["from"]:
                    continue
                cutoff = min(period["until"], (day - timedelta(days=1)).isoformat())
                if current:
                    cutoff = min(cutoff, (date.fromisoformat(current["from"]) - timedelta(days=1)).isoformat())
                if period["from"] <= cutoff:
                    retained.append(dict(period, until=cutoff))
            if current:
                retained.append(current)
            history[species] = retained
    # Only actual data changes move the edition date. Repeats keep the same signed bytes.
    comparison = dict(prior)
    last = comparison.pop("updated", None)
    if rules != comparison or catalog != json.loads(previous.get("catalog.json", "{}")):
        last = day.isoformat()
    if last:
        rules["updated"] = last
    return {"catalog.json": encode(catalog).decode(), "europe-rules.json": encode(rules).decode()}, issues


def collect(folder, previous, day):
    bundled = {name: (release["ASSETS"] / name).read_text() for name in ("catalog.json", "europe-rules.json")}
    rules, issues = refresh_rules(bundled, previous, day)
    folder.mkdir(parents=True, exist_ok=True)
    data = encode(rules)
    (folder / "rules.json").write_bytes(data)
    for issue in issues:
        message = f'{issue["source"]}: {issue["reason"]}'
        # stdout is captured as the artifact digest; annotations belong on stderr.
        escaped = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print(f'::{issue["level"]}::{escaped}', file=sys.stderr)
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as action:
            for level in ("error", "warning"):
                action.write(f'{level}_count={sum(issue["level"] == level for issue in issues)}\n')
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as report:
            report.write("## Fishing rule update\n\n")
            if issues:
                report.write("Sources with exceptions in this edition\n\n")
                for issue in issues:
                    report.write(f'- **{issue["level"]}** `{issue["source"]}` {issue["reason"].splitlines()[0]}\n')
            else:
                report.write("All automatically monitored sources completed.\n")
    print(hashlib.sha256(data).hexdigest())


def apply(folder, rule_file, expected_digest):
    # The separate read-only rules job attests to its exact output via a workflow job output.
    if rule_file.is_symlink() or not 0 < rule_file.stat().st_size <= 4 * 1024 * 1024:
        raise ValueError("Invalid rule artifact")
    data = rule_file.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected_digest:
        raise ValueError("Rule artifact digest mismatch")
    rules = json.loads(data)
    if set(rules) != {"catalog.json", "europe-rules.json"}:
        raise ValueError("Unexpected rule files")
    atlas = validate(folder)
    atlas["anglingRules"] = rules
    release["write_edition"](atlas, folder, folder)
    validate(folder, expected_rules=rules)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    collect_args = commands.add_parser("collect")
    collect_args.add_argument("output", type=Path)
    collect_args.add_argument("previous", type=Path)
    apply_args = commands.add_parser("apply")
    apply_args.add_argument("candidate", type=Path)
    apply_args.add_argument("rules", type=Path)
    apply_args.add_argument("digest")
    args = parser.parse_args()
    if args.operation == "collect":
        collect(args.output, published_rules(args.previous), date.today())
    else:
        apply(args.candidate, args.rules, args.digest)
