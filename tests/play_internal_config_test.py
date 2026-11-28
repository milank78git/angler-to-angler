"""Exercise the actual account validator and fail-closed internal-build boundaries."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/play/check-internal-config.py"
SPEC = importlib.util.spec_from_file_location("play_internal_config", SCRIPT)
CONFIG = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIG)
PROJECT = "acyvvccylgcjudefvapg"


class InternalConfigTest(unittest.TestCase):
    """An internal AAB must target its declared project with public-only complete settings."""

    def settings(self):
        """Return nonsecret fixture settings accepted by the production asset generator."""
        return {"url": f"https://{PROJECT}.supabase.co", "publishableKey": "sb_publishable_fixture",
                "deploymentNotices": {"en": "Internal deployment fixture", "cs": "Internal deployment fixture"}}

    def test_valid_current_and_legacy_notice_formats(self):
        """Keep compatibility with already supported account configurations without duplicating their rules."""
        settings = self.settings()
        self.assertEqual(CONFIG.validate(json.dumps(settings), PROJECT), PROJECT)
        notices = settings.pop("deploymentNotices")
        settings.update(deploymentEn=notices["en"], deploymentCs=notices["cs"])
        self.assertEqual(CONFIG.validate(json.dumps(settings), PROJECT), PROJECT)

    def test_empty_missing_and_malformed_settings_fail(self):
        """The regular compile gate's empty-account behavior must never produce an internal candidate."""
        for raw in ("", " ", "{}", "null", "[]", "{"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                CONFIG.validate(raw, PROJECT)
        for project in ("", "invalid", "A" * 20, PROJECT + "/path"):
            with self.subTest(project=project), self.assertRaises(ValueError):
                CONFIG.validate(json.dumps(self.settings()), project)

    def test_pilot_and_mismatched_origins_fail(self):
        """Block accidental pilot use and lookalike origins even when their JSON otherwise validates."""
        settings = self.settings()
        with self.assertRaisesRegex(ValueError, "pilot"):
            CONFIG.validate(json.dumps(settings), CONFIG.PILOT_PROJECT)
        for origin in (f"https://{CONFIG.PILOT_PROJECT}.supabase.co", "https://other-project.supabase.co",
                       f"https://{PROJECT}.supabase.co.example.invalid", f"https://{PROJECT}.supabase.co/",
                       f"http://{PROJECT}.supabase.co", f"https://{PROJECT}.supabase.co:443"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                CONFIG.validate(json.dumps({**settings, "url": origin}), PROJECT)

    def test_shared_validator_rejects_secrets_and_incomplete_notices(self):
        """Verify that publishing restrictions remain identical to the actual build's asset generator."""
        settings = self.settings()
        invalid = [
            {**settings, "publishableKey": "sb_secret_never_package_this"},
            {**settings, "publishableKey": "eyJhbGciOiJIUzI1NiJ9.service_role.signature"},
            {**settings, "deploymentNotices": {"en": "Present"}},
            {**settings, "deploymentNotices": {"en": "Present", "cs": " "}},
            {**settings, "serviceRoleKey": "never-package"},
        ]
        for configuration in invalid:
            with self.subTest(configuration=configuration), self.assertRaises(ValueError):
                CONFIG.validate(json.dumps(configuration), PROJECT)

    def test_cli_cannot_fall_back_or_use_a_file_override(self):
        """Test settings are mandatory even if regular Play settings or an override file are present."""
        environment = {**os.environ, "ANGLER_PLAY_TEST_PROJECT_REF": PROJECT,
                       "ANGLER_PLAY_ACCOUNT_CONFIG": json.dumps(self.settings()), "ANGLER_ACCOUNT_CONFIG": ""}
        environment.pop("ANGLER_ACCOUNT_CONFIG_FILE", None)
        missing = subprocess.run([sys.executable, str(SCRIPT)], env=environment, capture_output=True, text=True)
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("ANGLER_PLAY_TEST_ACCOUNT_CONFIG", missing.stderr)
        environment.update(ANGLER_ACCOUNT_CONFIG=json.dumps(self.settings()), ANGLER_ACCOUNT_CONFIG_FILE="override.json")
        override = subprocess.run([sys.executable, str(SCRIPT)], env=environment, capture_output=True, text=True)
        self.assertNotEqual(override.returncode, 0)
        self.assertIn("ANGLER_ACCOUNT_CONFIG_FILE", override.stderr)
        self.assertNotIn("sb_publishable_fixture", override.stdout + override.stderr)


if __name__ == "__main__":
    unittest.main()
