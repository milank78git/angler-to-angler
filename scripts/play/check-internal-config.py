"""Reject incomplete or misrouted account settings before building an internal-test bundle."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
PILOT_PROJECT = "ybduerxxscdzjktbxchn"


def validate(raw, project_ref):
    """Reuse the packaged-account validator and require the explicitly selected isolated project."""
    if not isinstance(project_ref, str) or not re.fullmatch(r"[a-z]{20}", project_ref):
        raise ValueError("Set ANGLER_PLAY_TEST_PROJECT_REF to the isolated test project's reference")
    if project_ref == PILOT_PROJECT:
        raise ValueError("The pilot project cannot be used for financial license tests")
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("Set ANGLER_PLAY_TEST_ACCOUNT_CONFIG; an internal build cannot use an empty configuration")
    environment = dict(os.environ)
    environment.pop("ANGLER_ACCOUNT_CONFIG_FILE", None)
    environment["ANGLER_ACCOUNT_CONFIG"] = raw
    with TemporaryDirectory(prefix="angler-play-config-") as temporary:
        output = Path(temporary) / "account-config.json"
        result = subprocess.run([sys.executable, str(ROOT / "scripts/account-config.py"), str(output)],
                                env=environment, capture_output=True, text=True)
        if result.returncode:
            # Do not echo configuration or parser diagnostics that might contain a pasted secret.
            raise ValueError("Invalid public account configuration: use a publishable key and nonempty English/Czech deployment notices")
        configuration = json.loads(output.read_text())
    if not configuration:
        raise ValueError("An internal build requires a fully configured account, not an empty object")
    if configuration["url"] != f"https://{project_ref}.supabase.co":
        raise ValueError("Account URL must exactly match the isolated ANGLER_PLAY_TEST_PROJECT_REF")
    return project_ref


def main():
    """Validate only explicit test settings and print no account key or deployment notice."""
    if os.environ.get("ANGLER_ACCOUNT_CONFIG_FILE"):
        raise ValueError("Unset ANGLER_ACCOUNT_CONFIG_FILE so it cannot override the checked internal-test settings")
    project_ref = validate(os.environ.get("ANGLER_ACCOUNT_CONFIG", ""),
                           os.environ.get("ANGLER_PLAY_TEST_PROJECT_REF", ""))
    print(f"Internal-test account settings verified for {project_ref}; store and backend readiness require separate checks.")


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        raise SystemExit(str(error)) from None
