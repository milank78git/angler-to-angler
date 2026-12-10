"""Verify the national PZW register is imported atomically across publisher mirrors."""
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

scripts = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(scripts))
import_pzw = runpy.run_path(str(scripts / "import-europe-waters.py"))["polish_union"]


def page(code):
    rows = [{"id": code, "name": f"Water {code}", "active": 1, "deleted_at": None,
             "e_coordinate": None, "n_coordinate": None}]
    return ('<div class="myajaxlist_content myajaxlist_content_fishery_list " data-pagescount="2">'
            + "<script>.html('<h3>" + json.dumps(rows) + "</h3>');</script></div>").encode()


class PolishRegisterTest(unittest.TestCase):
    def test_restart_after_partial_download_preserves_only_complete_mirror(self):
        def read(url, **options):
            if "zezwolenia.pzw.pl" in url:
                return page(101 if url.endswith("=1") else 102)
            if url.endswith("=2"):
                raise TimeoutError("page unavailable")
            return page(99)
        with patch.dict(import_pzw.__globals__, get=read):
            self.assertEqual([row["code"] for row in import_pzw()], ["101", "102"])

    def test_duplicate_pages_on_both_hosts_are_reported(self):
        with patch.dict(import_pzw.__globals__, get=lambda *a, **k: page(1)):
            with self.assertRaisesRegex(ValueError, "pzw.pl: Duplicate.*zezwolenia.pzw.pl: Duplicate"):
                import_pzw()


if __name__ == "__main__":
    unittest.main()
