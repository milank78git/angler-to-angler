"""Collect the day-specific conditions shown on official RIS cards for the offline atlas."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.client import HTTPException
import json
import re
from threading import Event
from urllib.error import HTTPError
from urllib.request import Request, urlopen

# The dated endpoint resolves inherited rules, local exceptions and temporary closures for ONE day.
# Include a weekend in a Friday edition without extrapolating any individual response.
COVERAGE_DAYS = 3
CLOCK = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
HOUR_FIELDS = {"sid", "datumOd", "datumDo", "typReviru", "platny", "jeZakazano", "hodOd", "hodDo", "poznamka"}


def valid_window(window):
    if not isinstance(window, list) or len(window) not in (2, 3):
        return False
    if not all(isinstance(s, str) for s in window):
        return False
    start, end = window[:2]
    if not CLOCK.fullmatch(start) or not (end == "24:00" or CLOCK.fullmatch(end)) or start == end:
        return False
    return len(window) == 2 or (0 < len(window[2]) <= 1500 and all(ord(c) >= 32 for c in window[2]))



def daily_windows(data, day):
    """Retain complete, qualified windows only when the dated response permits fishing."""
    if not isinstance(data, dict):
        raise ValueError("Invalid RIS conditions")
    hours = data.get("denniDobaLovu", [])
    closures = data.get("kratkodobeHajeni", [])
    rules = data.get("podminkaLovu", [])
    if not all(isinstance(rows, list) and all(isinstance(r, dict) for r in rows) for rows in (hours, closures, rules)):
        raise ValueError("Invalid RIS condition group")
    if any(r.get("platny") is not False for r in closures):
        return []
    for rule in rules:
        kind = rule.get("druhPodminkyLovu")
        if not isinstance(kind, dict) or type(kind.get("id")) is not int:
            raise ValueError("Unknown RIS condition")
        if kind["id"] == 8 and rule.get("platny") is not False and (rule.get("jeZakazano") is not False or rule.get("poznamka")):
            return []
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


def collect_hours(ids, as_of, fetch):
    """Isolate failures by water and date. Respect rate limiting across the whole import."""
    days = [as_of + timedelta(days=n) for n in range(COVERAGE_DAYS)]
    limited = Event()

    def collect_water(pair):
        sid, key = pair
        hours = {}
        failed = 0
        for day in days:
            if limited.is_set():
                failed += 1
                continue
            try:
                windows = daily_windows(fetch(sid, day), day)
                if windows:
                    hours[day.isoformat()] = windows
            except HTTPError as error:
                if error.code == 429:
                    limited.set()
                failed += 1
            except (OSError, HTTPException, ValueError, TypeError, KeyError):
                failed += 1
        return key, hours, failed

    by_water = {}
    failures = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        for key, hours, failed in pool.map(collect_water, ids.items()):
            failures += failed
            if hours:
                by_water[key] = hours
    if failures:
        print(f"::warning::{failures} water/date requests for RIS hours unavailable or invalid")
    return {"asOf": as_of.isoformat(), "byWater": by_water}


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
