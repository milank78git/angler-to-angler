"""Fingerprint the legal text or register entry used by each reviewed atlas rule."""
from datetime import date
from hashlib import sha256
from http.client import HTTPException
import json
import re
import subprocess
from urllib.parse import quote, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from xml.etree import ElementTree

from rule_sources import Article, SourceChanged


class PublisherRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # CELLAR content negotiation returns its own canonical HTTP identifier.
        # Retrieve the document over TLS even when the Location uses that identifier.
        if newurl.startswith("http://publications.europa.eu/"):
            newurl = "https://" + newurl[7:]
        if urlsplit(newurl).scheme != "https":
            raise OSError("Publisher redirected outside HTTPS")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url, accept=None):
    headers = {"User-Agent": "AnglerToAngler/0.15 public source monitor"}
    if accept:
        headers.update({"Accept": accept, "Accept-Language": "eng"})
    with build_opener(PublisherRedirect()).open(Request(url, headers=headers), timeout=22) as response:
        body = response.read(20_000_001)
        if len(body) > 20_000_000:
            raise OSError("Oversized publisher response")
        if response.status != 200 or not body:
            raise OSError(f"Publisher returned HTTP {response.status} without a complete document")
        return body, response.headers.get_content_type(), response.headers.get_content_charset() or "utf-8"


def danish_text(body):
    if not body.startswith(b"%PDF-"):
        raise OSError("Publisher did not return a PDF")
    result = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", "-", "-"], input=body,
                            capture_output=True, timeout=30, check=True)
    text = result.stdout.decode("utf-8").strip()
    # The register regenerates the first line with today's print date.
    first, _, text = text.partition("\n")
    if not first.startswith("Udskriftsdato:") or "BEK nr 1198 af 07/06/2021 (Gældende)" not in text:
        raise SourceChanged("Danish order is missing or no longer in force")
    if len(text) < 500:
        raise SourceChanged("Missing PDF text")
    return " ".join(text.split())


def section(text, pattern):
    matches = re.findall(pattern, text)
    if len(matches) != 1:
        raise SourceChanged("Missing or ambiguous legal section")
    return matches[0].strip()


def lithuanian_provisions(text):
    text = " ".join(text.split())
    sizes = section(text, r"(111\. Pagautas .*?) Papildyta punktu:")
    rivers = section(text, r"taisyklių 2 priedas [^_]*?(Eil\. Nr\. .*?) _{3,}")
    special = section(text, r"taisyklių 7 priedas [^_]*?(Šiame priede .*?) _{3,}")
    return [sizes, rivers, special]


def lithuanian_mirror(scope, visible_text):
    # This open-data edition republishes the Seimas text. Both routes must yield
    # identical provisions, river/lake lists and the same effective date.
    base = scope["fallback"]
    raw, _, encoding = download(base)
    page = raw.decode(encoding)
    start = section(page, r'Seimo kanceliarijos suvestinė redakcija nuo (\d{4}-\d{2}-\d{2}) ·')
    raw, _, encoding = download(scope["editionIndex"])
    current = section(visible_text(raw.decode(encoding)), r"(\d{4}-\d{2}-\d{2}) Galiojantis\b")
    if current != start:
        raise SourceChanged("Lithuanian registers disagree about the current edition")
    parts = []
    for path in ("p/11-1/", "priedas/2/", "priedas/7/"):
        raw, _, encoding = download(base + path)
        words = Article("law", visible_only=True).extract(raw.decode(encoding))
        if path == "p/11-1/":
            words = words.replace("11¹.", "111.", 1).partition(" Papildyta punktu:")[0]
        parts.append(words)
    return "\n".join([start, *parts])


def lithuanian_text(document):
    # Select locally from the register's edition dates. The public API can fail
    # on compound nullable date predicates even when this document is available.
    base = "https://get.data.gov.lt/datasets/gov/lrsk/teises_aktai/Suvestine/"
    query = f'dokumento_id="{document}"&select(_id,dokumento_id,galioja_nuo,galioja_iki)&limit(1000)'
    raw, _, _ = download(base + ":format/json?" + quote(query, safe="&=(),"))
    rows = json.loads(raw)["_data"]
    today = date.today().isoformat()
    current = [r for r in rows if r["dokumento_id"] == document and r["galioja_nuo"][:10] <= today
               and (not r["galioja_iki"] or r["galioja_iki"][:10] >= today)]
    if len(rows) >= 1000 or len(current) != 1:
        raise SourceChanged("Missing or ambiguous consolidated Lithuanian fishing rules")
    selected = current[0]
    raw, _, _ = download(base + quote(selected["_id"], safe="") + "/:format/json")
    edition = json.loads(raw)
    if any(edition[k] != selected[k] for k in selected) or not edition["tekstas_lt"].strip():
        raise SourceChanged("Lithuanian edition changed during download")
    return "\n".join([edition["galioja_nuo"][:10], *lithuanian_provisions(edition["tekstas_lt"])])


def cellar_text(scope):
    base = "https://publications.europa.eu/resource/"
    raw, _, _ = download(base + "cellar/" + scope["work"] + "/rdf/object/full")
    root = ElementTree.fromstring(raw)
    rdf = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
    cdm = "{http://publications.europa.eu/ontology/cdm#}"
    tracked = {cdm + name for name in ("amended_by", "corrected_by", "repealed_by")}
    subject = "http://publications.europa.eu/resource/celex/" + scope["celex"]
    relations = set()
    editions = set()
    prefix = "http://publications.europa.eu/resource/consolidation/" + scope["celex"][1:] + "%2F"
    for record in root.findall(f"./*[@{rdf}about='{subject}']"):
        for link in record:
            target = link.get(rdf + "resource", "")
            if link.tag in tracked:
                relations.add(link.tag + " " + target)
            if link.tag == cdm + "consolidated_by" and target.startswith(prefix):
                version = target[len(prefix):]
                if re.fullmatch(r"[0-9]{8}(?:_[0-9]{7})?", version):
                    editions.add(version)
    if not editions:
        raise SourceChanged("Missing consolidated edition for " + scope["celex"])
    url = base + "consolidation/" + scope["celex"][1:] + "%2F" + max(editions) + "?language=eng"
    raw, mime, _ = download(url, "application/xhtml+xml")
    if mime != "application/xhtml+xml":
        raise OSError("CELLAR did not return the English XHTML edition")
    document = ElementTree.fromstring(raw)
    parts = sorted(relations)
    for number in scope["articles"]:
        nodes = document.findall(f".//*[@id='art_{number}']")
        if len(nodes) != 1:
            raise SourceChanged(f"Missing or ambiguous Article {number}")
        parts.append(" ".join(" ".join(nodes[0].itertext()).split()))
    return "\n".join(parts)


def romanian_text(url, scope, visible_text):
    try:
        raw, _, encoding = download(url)
    except (OSError, HTTPException):
        raw, _, encoding = download(scope["fallback"])
        text = Article("public-legislation-html", visible_only=True).extract(raw.decode(encoding))
    else:
        text = visible_text(raw.decode(encoding))
    # Articles 1–6 identify the species, scope, exceptions and conditions for reopening.
    blocks = re.findall(r"Articolul 1\s*\(1\).*?(?=Articolul 7\b)", text, re.S)
    if len(blocks) != 1:
        raise SourceChanged("Missing or ambiguous Romanian order")
    text = blocks[0].translate(str.maketrans("şţŞŢ–", "șțȘȚ-")).replace("+ Articolul", "Articolul")
    return " ".join(re.findall(r"\w+|[^\w\s]", text.rstrip(" +")))


def reviewed_fingerprint(url, scope, visible_text):
    kind = scope.get("format")
    if kind == "lithuanian-register":
        try:
            text = lithuanian_text(scope["document"])
        except (OSError, HTTPException):
            text = lithuanian_mirror(scope, visible_text)
    elif kind == "cellar":
        text = cellar_text(scope)
    elif kind == "romanian-order":
        text = romanian_text(url, scope, visible_text)
    elif kind == "flemish-codex":
        raw, _, encoding = download(url)
        body = visible_text(raw.decode(encoding))
        articles = re.findall(r"\bArtikel 15\. .*?(?=\bArtikel 16\. )", body)
        if len(articles) != 1:
            raise SourceChanged("Missing or ambiguous Flemish Article 15")
        text = articles[0].strip()
    elif kind == "danish-register":
        raw, _, _ = download(scope.get("mirror", url))
        text = danish_text(raw)
    else:
        raise ValueError(f"Unknown rule monitor format: {kind}")
    return sha256(text.encode()).hexdigest()
