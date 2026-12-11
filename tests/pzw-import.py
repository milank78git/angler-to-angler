"""Verify the national PZW register is imported atomically across publisher mirrors."""
import json
from contextlib import redirect_stderr
import io
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from urllib.error import URLError
from urllib import request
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

    def test_both_unreachable_mirrors_preserve_network_failure_type(self):
        def offline(*args, **kwargs):
            raise TimeoutError("offline")
        with patch.dict(import_pzw.__globals__, get=offline):
            with self.assertRaisesRegex(URLError, "pzw.pl: offline.*zezwolenia.pzw.pl: offline"):
                import_pzw()

    def test_importer_clis_reserve_exit_75_for_network_failures(self):
        for script in ("import-czech-waters.py", "import-europe-waters.py"):
            with self.subTest(script=script), tempfile.TemporaryDirectory() as folder:
                arguments = ([folder, "--download", "--output", folder] if "czech" in script else ["AGE", folder + "/age.json"])
                with patch.object(sys, "argv", [script, *arguments, "--as-of", "2026-12-11"]), \
                        patch.object(request, "urlopen", side_effect=URLError("offline")), \
                        patch("time.sleep"), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as result:
                    runpy.run_path(str(scripts / script), run_name="__main__")
                self.assertEqual(result.exception.code, 75)
                for error in (ValueError("invalid data"), OSError("local IO failure"), RuntimeError("importer bug")):
                    with patch.object(sys, "argv", [script, *arguments, "--as-of", "2026-12-11"]), \
                            patch.object(request, "urlopen", side_effect=error), patch("time.sleep"), \
                            self.assertRaises(type(error)):
                        runpy.run_path(str(scripts / script), run_name="__main__")

    def test_unreachable_mirror_does_not_hide_invalid_primary_data(self):
        def read(url, **options):
            if "zezwolenia.pzw.pl" in url:
                raise TimeoutError("offline")
            return page(1)
        with patch.dict(import_pzw.__globals__, get=read):
            with self.assertRaisesRegex(ValueError, "Duplicate.*offline"):
                import_pzw()


if __name__ == "__main__":
    unittest.main()
