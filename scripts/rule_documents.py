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


def pdf_text(body, danish):
    if not body.startswith(b"%PDF-"):
        raise OSError("Publisher did not return a PDF")
    result = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", "-", "-"], input=body,
                            capture_output=True, timeout=30, check=True)
    text = result.stdout.decode("utf-8").strip()
    if danish:
        # The register regenerates the first line with today's print date.
        first, _, text = text.partition("\n")
        if not first.startswith("Udskriftsdato:") or "BEK nr 1198 af 07/06/2021 (Gældende)" not in text:
            raise SourceChanged("Danish order is missing or no longer in force")
    if len(text) < 500:
        raise SourceChanged("Missing PDF text")
    return " ".join(text.split())


def lithuanian_text(document):
    # All editions are available from the Seimas open data register. Let the server
    # select the applicable interval, including a current edition with a known end.
    today = date.today().isoformat()
    query = (f'dokumento_id="{document}"&galioja_nuo<="{today}T23:59:59"'
             f'&(galioja_iki=null|galioja_iki>="{today}T00:00:00")'
             '&select(dokumento_id,galioja_nuo,galioja_iki,tekstas_lt)')
    url = "https://get.data.gov.lt/datasets/gov/lrsk/teises_aktai/Suvestine/:format/json?" + quote(query, safe="&=(),")
    raw, _, _ = download(url)
    rows = json.loads(raw)["_data"]
    if len(rows) != 1 or rows[0]["dokumento_id"] != document or not rows[0]["tekstas_lt"].strip():
        raise SourceChanged("Missing or ambiguous consolidated Lithuanian fishing rules")
    return " ".join(rows[0]["tekstas_lt"].split())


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
        text = lithuanian_text(scope["document"])
    elif kind == "cellar":
        text = cellar_text(scope)
    elif kind == "romanian-order":
        text = romanian_text(url, scope, visible_text)
    elif kind in ("pdf-text", "danish-register"):
        raw, _, _ = download(scope.get("mirror", url))
        text = pdf_text(raw, kind == "danish-register")
    else:
        raise ValueError(f"Unknown rule monitor format: {kind}")
    return sha256(text.encode()).hexdigest()
