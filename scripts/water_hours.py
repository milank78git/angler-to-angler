"""Collect the day-specific conditions shown on official RIS cards for the offline atlas."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.client import HTTPException
import json
from pathlib import Path
import re
from threading import Event
from urllib.error import HTTPError
from urllib.request import Request, urlopen

# The dated endpoint resolves inherited rules, local exceptions and temporary closures for ONE day.
# Include a weekend in a Friday edition without extrapolating any individual response.
COVERAGE_DAYS = 3
CLOCK = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
HOUR_FIELDS = {"sid", "datumOd", "datumDo", "typReviru", "platny", "jeZakazano", "hodOd", "hodDo", "poznamka"}
METHOD_GROUPS = json.loads((Path(__file__).resolve().parents[1] / "data/waters/cz-provider-schema.json").read_bytes())["methodGroups"]
METHOD_KEYS = {entry[0] for group in METHOD_GROUPS.values() for entry in group["values"].values()}
METHOD_QUALIFICATIONS = {"note", "gear", "bait"}


def method_text(value):
    """Keep the complete publisher text without inferring the meaning of its restrictions."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Invalid method qualification")
    value = " ".join(value.split())
    if len(value) > 6000 or any(ord(c) < 32 for c in value):
        raise ValueError("Invalid method text")
    return value or None


def valid_window(window):
    if not isinstance(window, list) or len(window) not in (2, 3):
        return False
    if not all(isinstance(s, str) for s in window):
        return False
    start, end = window[:2]
    if not CLOCK.fullmatch(start) or not (end == "24:00" or CLOCK.fullmatch(end)) or start == end:
        return False
    return len(window) == 2 or (0 < len(window[2]) <= 1500 and all(ord(c) >= 32 for c in window[2]))



def water_prohibited(data):
    """Recognize a temporary water-wide closure before showing any species season."""
    if not isinstance(data, dict):
        raise ValueError("Invalid RIS conditions")
    closures = data.get("kratkodobeHajeni", [])
    rules = data.get("podminkaLovu", [])
    if not all(isinstance(rows, list) and all(isinstance(r, dict) for r in rows) for rows in (closures, rules)):
        raise ValueError("Invalid RIS condition group")
    if any(r.get("platny") is not False for r in closures):
        return True
    for rule in rules:
        kind = rule.get("druhPodminkyLovu")
        if not isinstance(kind, dict) or type(kind.get("id")) is not int:
            raise ValueError("Unknown RIS condition")
        if kind["id"] == 8 and rule.get("platny") is not False and (rule.get("jeZakazano") is not False or rule.get("poznamka")):
            return True
    return False


def daily_windows(data, day):
    """Retain complete, qualified windows only when the dated response permits fishing."""
    if water_prohibited(data):
        return []
    hours = data.get("denniDobaLovu", [])
    if not isinstance(hours, list) or not all(isinstance(row, dict) for row in hours):
        raise ValueError("Invalid RIS hours")
    windows = []
    for row in hours:
        if row.get("platny") is False:
            continue
        if row.get("platny") is not True or row.keys() - HOUR_FIELDS:
            raise ValueError("Unrecognized RIS hours")
        start, end = (date.fromisoformat(row[k]) for k in ("datumOd", "datumDo"))
        if not start <= day <= end:
            continue
        if row.get("jeZakazano") is not False:
            return []
        window = [row.get("hodOd"), row.get("hodDo")]
        note = row.get("poznamka")
        if note is not None:
            if not isinstance(note, str):
                raise ValueError("Invalid RIS hours qualification")
            if note.strip():
                window.append(" ".join(note.split()))
        if not valid_window(window):
            raise ValueError("Invalid RIS time window")
        if window not in windows:
            windows.append(window)
    return windows


def fetch_conditions(api, sid, day):
    if not re.fullmatch(r"[0-9]{1,30}", sid):
        raise ValueError("Invalid RIS water identity")
    url = f"{api}/by-sid/{sid}/podminky?datum={day.isoformat()}"
    with urlopen(Request(url, headers={"Accept": "application/json"}), timeout=10) as response:
        if response.geturl() != url or response.headers.get_content_type() != "application/json":
            raise ValueError("Unexpected RIS response")
        payload = response.read(262145)
    if len(payload) > 262144:
        raise ValueError("Oversized RIS response")
    return json.loads(payload)


def czech_species_names():
    """Only unambiguous publisher names can identify an offline catalogue species."""
    asset = Path(__file__).resolve().parents[1] / "app/src/main/assets/fish-names-cs.json"
    names = {}
    for latin, label in json.loads(asset.read_bytes()).items():
        key = label.strip().casefold()
        names[key] = None if key in names else latin
    return names


def daily_species(data, day, names):
    """Read the species table for the queried day, isolating ambiguous rows by species."""
    rows = data.get("miryAHajeni", [])
    if not isinstance(rows, list):
        raise ValueError("Invalid RIS species table")
    table, rejected = {}, set()
    allowed = {"sid", "datumOd", "datumDo", "typReviru", "platny", "druhRyby", "jeHajen", "dolniMira", "horniMira"}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid RIS species row")
        if row.get("platny") is False:
            continue
        fish = row.get("druhRyby")
        if not isinstance(fish, dict) or not isinstance(fish.get("popis"), str):
            raise ValueError("Unidentified RIS species")
        latin = names.get(fish["popis"].strip().casefold())
        if not latin:
            continue
        try:
            start, end = (date.fromisoformat(row[k]) for k in ("datumOd", "datumDo"))
            if start > end:
                raise ValueError("Inverted dates")
            if not start <= day <= end:
                continue
            if row.keys() - allowed or row.get("platny") is not True or type(row.get("jeHajen")) is not bool:
                raise ValueError("Unsupported RIS species rule")
            rule = {"closed": row["jeHajen"]}
            for field, key in (("dolniMira", "minCm"), ("horniMira", "maxCm")):
                if field in row:
                    size = row[field]
                    if type(size) is not int or not 0 < size <= 300:
                        raise ValueError("Invalid size")
                    rule[key] = size
            if rule.get("maxCm", 300) < rule.get("minCm", 0) or latin in table:
                raise ValueError("Conflicting local rules")
            table[latin] = rule
        except (ValueError, KeyError, TypeError):
            rejected.add(latin)
    return {latin: rule for latin, rule in table.items() if latin not in rejected}


def daily_methods(data, day):
    """Use explicit dated publisher decisions; missing, ambiguous or extended rules stay unknown."""
    if water_prohibited(data):
        return {}
    table, rejected = {}, set()
    common = {"sid", "datumOd", "datumDo", "typReviru", "platny", "jeZakazano", "poznamka"}
    for field, group in METHOD_GROUPS.items():
        rows = data.get(field, [])
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError("Invalid RIS methods group")
        for row in rows:
            if row.get("platny") is False:
                continue
            kind = row.get(group["kind"])
            if not isinstance(kind, dict) or type(kind.get("id")) is not int:
                raise ValueError("Unidentified RIS method")
            identity = group["values"].get(str(kind["id"]))
            if not identity:
                continue
            key, label = identity
            try:
                start, end = (date.fromisoformat(row[k]) for k in ("datumOd", "datumDo"))
                if start > end:
                    raise ValueError("Inverted method dates")
                if not start <= day <= end:
                    continue
                if (row.keys() - (common | {group["kind"]} | set(group["details"]))
                        or row.get("platny") is not True or type(row.get("jeZakazano")) is not bool
                        or kind.keys() - {"id", "popis", "poznamka"}
                        or kind.get("popis", "").strip().casefold() != label.casefold()):
                    raise ValueError("Unsupported RIS method rule")
                # Preserve local qualifications, gear and bait restrictions as publisher text.
                details = {}
                description = method_text(kind.get("poznamka"))
                if description:
                    details["description"] = description
                for source, target in [("poznamka", "note"), *group["details"].items()]:
                    value = row.get(source)
                    if value is None:
                        continue
                    if target == "rods":
                        if type(value) is not int or not 0 <= value <= 10:
                            raise ValueError("Invalid rod count")
                    else:
                        value = method_text(value)
                        if not value:
                            continue
                    details[target] = value
                # RIS can place section exceptions in equipment or bait text, not just notes.
                # Do not try to identify permissions by keywords in a free-text legal condition.
                qualified = bool(details.keys() & METHOD_QUALIFICATIONS)
                state = "prohibited" if row["jeZakazano"] else "conditional" if qualified else "allowed"
                rule = {"status": state, **details}
                if key in table:
                    raise ValueError("Multiple active method rules")
                table[key] = rule
            except (ValueError, KeyError, TypeError, AttributeError):
                rejected.add(key)
    return {key: rule for key, rule in table.items() if key not in rejected}


def collect_conditions(ids, as_of, fetch):
    """Isolate failures by water and date. Respect rate limiting across the whole import."""
    days = [as_of + timedelta(days=n) for n in range(COVERAGE_DAYS)]
    limited = Event()
    names = czech_species_names()

    def collect_water(pair):
        sid, key = pair
        hours, species, methods = {}, {}, {}
        failed = 0
        for day in days:
            if limited.is_set():
                failed += 1
                continue
            try:
                data = fetch(sid, day)
                if water_prohibited(data):
                    continue
                try:
                    windows = daily_windows(data, day)
                    if windows:
                        hours[day.isoformat()] = windows
                except (ValueError, KeyError, TypeError):
                    failed += 1
                for target, parse in ((species, lambda: daily_species(data, day, names)),
                                      (methods, lambda: daily_methods(data, day))):
                    try:
                        table = parse()
                        if table:
                            target[day.isoformat()] = table
                    except (ValueError, KeyError, TypeError):
                        failed += 1
            except HTTPError as error:
                if error.code == 429:
                    limited.set()
                failed += 1
            except (OSError, HTTPException, ValueError, TypeError, KeyError):
                failed += 1
        return key, hours, species, methods, failed

    by_water = {}
    references, tables, indices = {}, [], {}
    method_references, method_tables, method_indices = {}, [], {}
    failures = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        for key, hours, species, methods, failed in pool.map(collect_water, ids.items()):
            failures += failed
            if hours:
                by_water[key] = hours
            for day, table in species.items():
                # Most waters share tables across dates and other waters.
                identity = json.dumps(table, sort_keys=True)
                if identity not in indices:
                    indices[identity] = len(tables)
                    tables.append(table)
                references.setdefault(key, {})[day] = indices[identity]
            for day, table in methods.items():
                identity = json.dumps(table, sort_keys=True)
                if identity not in method_indices:
                    method_indices[identity] = len(method_tables)
                    method_tables.append(table)
                method_references.setdefault(key, {})[day] = method_indices[identity]
    if failures:
        print(f"::warning::{failures} water/date requests for RIS conditions unavailable or invalid")
    return ({"asOf": as_of.isoformat(), "byWater": by_water},
            {"asOf": as_of.isoformat(), "byWater": references, "tables": tables},
            {"asOf": as_of.isoformat(), "byWater": method_references, "tables": method_tables})


def validate_methods(edition, water_ids):
    """Validate complete method tables and references before signing an offline edition."""
    if not isinstance(edition, dict) or set(edition) != {"asOf", "byWater", "tables"}:
        raise ValueError("Invalid methods edition")
    stamp = date.fromisoformat(edition["asOf"])
    if stamp.isoformat() != edition["asOf"] or stamp > datetime.now(timezone.utc).date():
        raise ValueError("Invalid methods issue date")
    days = {(stamp + timedelta(days=n)).isoformat() for n in range(COVERAGE_DAYS)}
    tables, records = edition["tables"], edition["byWater"]
    if not isinstance(tables, list) or not isinstance(records, dict) or not records.keys() <= water_ids:
        raise ValueError("Invalid method tables or water")
    for table in tables:
        if not isinstance(table, dict) or not table or not table.keys() <= METHOD_KEYS:
            raise ValueError("Invalid method identity")
        for rule in table.values():
            if (not isinstance(rule, dict) or rule.keys() - {"status", "note", "gear", "bait", "rods", "description"}
                    or rule.get("status") not in ("allowed", "conditional", "prohibited")):
                raise ValueError("Invalid method decision")
            for key, value in rule.items():
                if key == "rods":
                    if type(value) is not int or not 0 <= value <= 10:
                        raise ValueError("Invalid method rod count")
                elif not isinstance(value, str) or not value.strip() or len(value) > 6000 or any(ord(c) < 32 for c in value):
                    raise ValueError("Invalid method text")
            qualified = bool(rule.keys() & METHOD_QUALIFICATIONS)
            if (rule["status"] == "conditional" and not qualified
                    or rule["status"] == "allowed" and qualified):
                raise ValueError("Missing or hidden method condition")
    for calendar in records.values():
        if (not isinstance(calendar, dict) or not calendar or not calendar.keys() <= days
                or any(type(i) is not int or not 0 <= i < len(tables) for i in calendar.values())):
            raise ValueError("Invalid method day or reference")


def validate_hours(edition, water_ids):
    """Only allow exact checked days and bounded hour values for known CRS identities."""
    if not isinstance(edition, dict) or set(edition) != {"asOf", "byWater"}:
        raise ValueError("Invalid fishing hours edition")
    stamp = date.fromisoformat(edition["asOf"])
    if stamp.isoformat() != edition["asOf"] or stamp > datetime.now(timezone.utc).date():
        raise ValueError("Invalid fishing hours issue date")
    valid_days = {(stamp + timedelta(days=n)).isoformat() for n in range(COVERAGE_DAYS)}
    records = edition["byWater"]
    if not isinstance(records, dict) or not records.keys() <= water_ids:
        raise ValueError("Unknown fishing hours water")
    for calendar in records.values():
        if not isinstance(calendar, dict) or not calendar or not calendar.keys() <= valid_days:
            raise ValueError("Invalid fishing hours day")
        for windows in calendar.values():
            if not isinstance(windows, list) or not windows or not all(valid_window(w) for w in windows):
                raise ValueError("Invalid fishing hours windows")


def validate_species(edition, water_ids):
    """Accept only catalogue identities, checked dates and references into this edition."""
    if not isinstance(edition, dict) or set(edition) != {"asOf", "byWater", "tables"}:
        raise ValueError("Invalid species edition")
    stamp = date.fromisoformat(edition["asOf"])
    if stamp.isoformat() != edition["asOf"] or stamp > datetime.now(timezone.utc).date():
        raise ValueError("Invalid species issue date")
    valid_days = {(stamp + timedelta(days=n)).isoformat() for n in range(COVERAGE_DAYS)}
    tables = edition["tables"]
    if not isinstance(tables, list):
        raise ValueError("Invalid species tables")
    names = set(czech_species_names().values())
    for table in tables:
        if not isinstance(table, dict) or not table or not table.keys() <= names:
            raise ValueError("Unknown species in RIS table")
        for rule in table.values():
            if (not isinstance(rule, dict) or rule.keys() - {"closed", "minCm", "maxCm"}
                    or type(rule.get("closed")) is not bool):
                raise ValueError("Invalid species rule")
            sizes = [rule[k] for k in ("minCm", "maxCm") if k in rule]
            if any(type(cm) is not int or not 0 < cm <= 300 for cm in sizes) or sizes != sorted(sizes):
                raise ValueError("Invalid species size")
    records = edition["byWater"]
    if not isinstance(records, dict) or not records.keys() <= water_ids:
        raise ValueError("Unknown species rule water")
    for calendar in records.values():
        if (not isinstance(calendar, dict) or not calendar or not calendar.keys() <= valid_days
                or any(type(i) is not int or not 0 <= i < len(tables) for i in calendar.values())):
            raise ValueError("Invalid species rule day or table")
