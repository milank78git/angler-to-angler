"""Keep refund polling active during a sales pause without weakening scan completion."""
from datetime import datetime, timedelta, timezone
import importlib.util
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location("play_voids", Path(__file__).parents[1] / "scripts/play/voids.py")
voids = importlib.util.module_from_spec(spec)
spec.loader.exec_module(voids)


class Database:
    """Record the transaction and distinguish commit from a failed provider scan."""

    def __init__(self, environment):
        """Provide a recent watermark and immutable financial environment."""
        self.environment = environment
        self.queries = []
        self.committed = False

    def __enter__(self):
        """Return the database connection used by the production poller."""
        return self

    def __exit__(self, error_type, error, traceback):
        """Commit only the complete successful scan, matching the driver context manager."""
        self.committed = error_type is None

    def execute(self, query, parameters=None):
        """Capture writes and return only the state requested by the refund poller."""
        self.queries.append((query, parameters))
        if query.startswith("select void_checked_at,environment"):
            return Mock(fetchone=lambda: (datetime.now(timezone.utc)-timedelta(hours=1), self.environment))
        return Mock()


class Polling(unittest.TestCase):
    """Exercise real polling control flow with deterministic provider and connection boundaries."""

    def poll(self, environment, responses, configured="test"):
        """Run the shipped poller without Google credentials or a hosted database."""
        database = Database(environment)
        session = Mock()
        session.get.side_effect = responses
        google = types.ModuleType("google")
        auth = types.ModuleType("google.auth")
        auth.default = Mock(return_value=(object(), "test-project"))
        google.auth = auth
        transport = types.ModuleType("google.auth.transport")
        requests = types.ModuleType("google.auth.transport.requests")
        requests.AuthorizedSession = Mock(return_value=session)
        psycopg = types.ModuleType("psycopg")
        psycopg.connect = Mock(return_value=database)
        adapters = types.ModuleType("psycopg.types.json")
        adapters.Jsonb = lambda value: value
        modules = {"google": google, "google.auth": auth, "google.auth.transport": transport,
                   "google.auth.transport.requests": requests, "psycopg": psycopg,
                   "psycopg.types": types.ModuleType("psycopg.types"), "psycopg.types.json": adapters}
        with patch.dict(sys.modules, modules), patch.dict(os.environ, {"PLAY_PURCHASE_MODE": configured}):
            try:
                voids.main()
            except (ValueError, RuntimeError) as error:
                return database, session, error
        return database, session, None

    def test_paused_test_store_uses_immutable_environment_and_finishes_pages(self):
        """Polling does not depend on storefront mode and saves the watermark after the last page."""
        first = Mock(status_code=200)
        first.json.return_value = {"voidedPurchases": [{"purchaseToken": "first"}],
                                   "tokenPagination": {"nextPageToken": "next"}}
        second = Mock(status_code=200)
        second.json.return_value = {"voidedPurchases": [{"purchaseToken": "second"}]}
        database, session, error = self.poll("test", [first, second])
        self.assertIsNone(error)
        self.assertTrue(database.committed)
        self.assertEqual(session.get.call_count, 2)
        reversals = [query for query, parameters in database.queries if "receipt('void'" in query]
        self.assertEqual(len(reversals), 2)
        self.assertTrue(database.queries[-1][0].startswith("update angler_commerce.settings set void_checked_at="))
        self.assertFalse(any("void_checked_at,mode" in query for query, parameters in database.queries))

    def test_pristine_and_wrong_environments_cannot_poll_or_advance_watermark(self):
        """A paused environment remains fixed; unset and mismatched configurations fail before Google calls."""
        for environment, configured in ((None, "test"), ("test", "live"), ("live", "test")):
            with self.subTest(environment=environment, configured=configured):
                database, session, error = self.poll(environment, [], configured)
                self.assertIsInstance(error, ValueError)
                self.assertFalse(database.committed)
                session.get.assert_not_called()
                self.assertFalse(any(query.startswith("update ") for query, parameters in database.queries))

    def test_later_page_failure_does_not_commit_partial_reversals_or_watermark(self):
        """Retrying a provider outage must repeat the entire scan instead of skipping unseen refunds."""
        first = Mock(status_code=200)
        first.json.return_value = {"voidedPurchases": [{"purchaseToken": "first"}],
                                   "tokenPagination": {"nextPageToken": "next"}}
        failed = Mock(status_code=503)
        database, session, error = self.poll("test", [first, failed])
        self.assertIsInstance(error, RuntimeError)
        self.assertFalse(database.committed)
        self.assertEqual(session.get.call_count, 2)
        self.assertFalse(any(query.startswith("update ") for query, parameters in database.queries))


if __name__ == "__main__":
    unittest.main()
