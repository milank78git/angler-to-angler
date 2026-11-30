"""Pin accepted legal texts per revision and compare the generated public copy."""
import hashlib
import html
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata

root = Path(__file__).resolve().parents[1]
assets = root / "app/src/main/assets"
store = (root / "app/src/main/java/app/anglers/journal/AccountStore.java").read_text()
revision = re.search(r'String REVISION = "([0-9.-]+)"', store)[1]
history = json.loads((root / "data/account-document-revisions.json").read_bytes())
pins = history[revision]
actual = {}
corrections = json.loads((root / "data/account-notice-corrections.json").read_bytes())
for locale in ("cs", "en"):
    notice = corrections["notices"][locale]["current"]
    actual[f"deployment-notice-{locale}"] = hashlib.sha256(notice.encode("utf-8")).hexdigest()
with tempfile.TemporaryDirectory() as temp:
    subprocess.run(["python3", root / "scripts/build-account-pages.py", temp], check=True)
    for locale in ("cs", "en"):
        for document in ("terms", "privacy", "optional-profile"):
            file = assets / f"{document}-{locale}.txt"
            actual[file.name] = hashlib.sha256(file.read_bytes()).hexdigest()
            paragraphs = file.read_text().strip().split("\n\n")
            assert revision in paragraphs[0]
            route = "terms" if document == "terms" else "privacy"
            page = (Path(temp) / route / "index.html").read_text()
            assert all(html.escape(part) in page for part in paragraphs), file.name
    for route in ('terms', 'privacy', 'delete-account'):
        text = (Path(temp) / route / 'index.html').read_text().lower()
        text = "".join(ch for ch in unicodedata.normalize("NFKD", text) if not unicodedata.combining(ch))
        for word in ('payout','checkout','purchase','billing','refund','credit pack','test credit',
                     'platebni','platby','vyplat','zakoupen','kredit','penezenk'):
            assert word not in text, f'Inactive payment instructions on {route}: {word}'

assert pins == actual, "Publish changed legal texts under a new revision"

# The payment-terms release changes only the headings of the shared privacy
# bundle. Compare normalized bytes with the previously accepted immutable pins.
if revision == "2026-11-28":
    for locale in ("cs", "en"):
        for document in ("privacy", "optional-profile"):
            file = assets / f"{document}-{locale}.txt"
            heading, body = file.read_bytes().split(b"\n", 1)
            previous = heading.replace(revision.encode(), b"2026-11-26.2") + b"\n" + body
            assert hashlib.sha256(previous).hexdigest() == history["2026-11-26.2"][file.name], \
                "The payment terms release must preserve the existing privacy notice contents"

# The installed revision and the current database revision must agree before packaging.
helpers = []
for migration in sorted((root / "supabase/migrations").glob("*.sql")):
    sql = migration.read_text()
    helpers.extend(re.findall(r"function\s+angler_private\.document_revision\(\)\s+returns text.*?as \$\$select '([^']+)'::text\$\$", sql, re.S | re.I))
assert helpers and helpers[-1] == revision, "Align the app and database legal revisions"
