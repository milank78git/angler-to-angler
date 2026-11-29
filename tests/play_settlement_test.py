"""Verify international statements and the boundary between rehearsals and bank instructions."""
import contextlib
import csv
from datetime import date
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("settlement", Path(__file__).resolve().parents[1] / "scripts/play/settlement.py")
settlement = importlib.util.module_from_spec(spec)
spec.loader.exec_module(settlement)

HEADERS = ["Package ID", "SKU ID", "Description", "Transaction Type", "Refund Type",
           "Merchant Currency", "Buyer Currency", "Amount (Merchant Currency)"]


class StatementCase(unittest.TestCase):
    """Create complete encoded statements without relying on real payment credentials."""

    def statement(self, entries, *, sku="credits_100", merchant="CZK", buyer="GBP", encoding="utf-16", headers=None):
        """Write representative English report rows, allowing deliberate invalid-field overrides."""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "earnings.csv"
        with path.open("w", encoding=encoding, newline="") as data:
            writer = csv.DictWriter(data, fieldnames=headers or HEADERS, extrasaction="ignore")
            writer.writeheader()
            for entry in entries:
                if isinstance(entry, tuple):
                    kind, amount, refund = entry
                    entry = {"Transaction Type": kind, "Amount (Merchant Currency)": amount, "Refund Type": refund}
                writer.writerow({"Package ID": settlement.PACKAGE, "SKU ID": sku, "Description": "GPA.123",
                                 "Transaction Type": "Charge", "Refund Type": "", "Merchant Currency": merchant,
                                 "Buyer Currency": buyer, "Amount (Merchant Currency)": "100.00", **entry})
        return path

    def report(self, entries, *, currency="CZK", **options):
        """Materialize the entire report so a later invalid order cannot be overlooked."""
        return list(settlement.earnings(self.statement(entries, **options), currency))


class Earnings(StatementCase):
    """Protect the actual net proceeds independently of the pack's universal credit count."""

    def test_gbp_buyer_uses_actual_czk_merchant_proceeds(self):
        """A UK purchase uses Google's converted amounts and exact signed deductions."""
        rows = [("Charge", "137.00", ""), ("Google fee", "-17.00", ""), ("Tax", "-22.00", "")]
        self.assertEqual(self.report(rows), [("GPA.123", "credits_100", "settle", 9800)])

    def test_jpy_buyer_and_euro_merchant_do_not_peg_credit_value(self):
        """A zero-decimal buyer currency does not change the merchant's two-decimal accounting."""
        rows = [("Charge", "12.50", ""), ("Google fee", "-1.25", ""), ("Tax", "-0.50", "")]
        self.assertEqual(self.report(rows, merchant="EUR", currency="EUR", buyer="JPY", sku="credits_50"),
                         [("GPA.123", "credits_50", "settle", 1075)])

    def test_utf8_and_legacy_products_remain_reconcilable(self):
        """Historical product IDs stay recognized without preserving a Czech-only buyer restriction."""
        rows = [("Charge", "100.00", ""), ("Google fee", "-12.40", ""), ("Tax", "-17.35", "")]
        for sku in ("credits_50_czk", "credits_100_czk"):
            with self.subTest(sku=sku):
                self.assertEqual(self.report(rows, sku=sku, buyer="EUR", encoding="utf-8-sig"),
                                 [("GPA.123", sku, "settle", 7025)])

    def test_grouped_amounts_and_zero_fee_are_exact(self):
        """Documented thousands separators and an explicit zero fee are handled without floats."""
        self.assertEqual(self.report([("Charge", "12,345.67", ""), ("Google fee", "0.00", "")])[0][3], 1_234_567)

    def test_full_refund_is_void_even_in_later_month(self):
        """A confirmed full refund reverses the original lot without needing the prior month's charge rows."""
        rows = [("Charge refund", "-100.00", "Full"), ("Google fee refund", "12.40", "Full"), ("Tax refund", "17.35", "Full")]
        self.assertEqual(self.report(rows), [("GPA.123", "credits_100", "void", None)])

    def test_same_month_full_refund_is_void(self):
        """An order charged and fully refunded in one report never becomes payable earnings."""
        rows = [("Charge", "100.00", ""), ("Google fee", "-15.00", ""),
                ("Charge refund", "-100.00", "Full"), ("Google fee refund", "15.00", "Full")]
        self.assertEqual(self.report(rows)[0][2], "void")

    def test_partial_unknown_and_unmatched_refunds_require_review(self):
        """Incomplete refund adjustments cannot silently change credited money."""
        for entries in ([('Charge refund', '-10.00', 'Partial')], [('Charge refund', '-100.00', '')],
                        [('Google fee refund', '1.00', '')], [('Tax refund', '1.00', 'Full')]):
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.report(entries)

    def test_currency_mismatch_and_malformed_buyer_fail_closed(self):
        """The merchant currency is fixed while buyer currency syntax remains independently validated."""
        rows = [("Charge", "100.00", ""), ("Google fee", "-15.00", "")]
        for options in ({"merchant": "EUR"}, {"buyer": "gbp"}, {"buyer": ""}, {"buyer": "XTS"},
                        {"currency": "JPY", "merchant": "JPY"}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.report(rows, **options)
        with self.assertRaises(ValueError):
            self.report([rows[0], {"Transaction Type": "Google fee", "Amount (Merchant Currency)": "-15.00", "Merchant Currency": "USD"}])

    def test_missing_charge_fee_or_duplicate_charge_fails(self):
        """A complete net amount needs exactly one charge and its fee rows."""
        for entries in ([('Charge', '100.00', '')], [('Google fee', '-15.00', '')],
                        [('Charge', '100.00', ''), ('Charge', '100.00', ''), ('Google fee', '-15.00', '')]):
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.report(entries)

    def test_sign_precision_nonfinite_and_overflow_fail(self):
        """Amounts with a wrong sign or unsupported precision cannot reach the ledger."""
        for value in ("NaN", "Infinity", "-Infinity", "1e2", "1.001", "12,34.00", "-10.00", "0.00", "90071992547409.92", "21474836.49"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.report([("Charge", value, ""), ("Google fee", "-0.01", "")])
        with self.assertRaises(ValueError):
            self.report([("Charge", "100.00", ""), ("Google fee", "15.00", "")])
        with self.assertRaises(ValueError):
            self.report([("Charge", "100.00", ""), ("Google fee", "-101.00", "")])

    def test_unrecognized_products_adjustments_and_headers_fail(self):
        """Unknown app revenue must be reconciled explicitly instead of disappearing from totals."""
        rows = [("Charge", "100.00", ""), ("Google fee", "-15.00", "")]
        with self.assertRaises(ValueError):
            self.report(rows, sku="credits_1000")
        with self.assertRaises(ValueError):
            self.report([("Adjustment", "10.00", "")])
        with self.assertRaises(ValueError):
            self.report(rows, headers=HEADERS[:-1])

    def test_multiple_products_or_buyer_currencies_in_order_fail(self):
        """A verified single-product receipt cannot absorb another SKU or currency under its order ID."""
        for change in ({"SKU ID": "credits_50"}, {"Buyer Currency": "EUR"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.report([("Charge", "100.00", ""),
                             {"Transaction Type": "Google fee", "Amount (Merchant Currency)": "-15.00", **change}])

    def test_separate_orders_accept_different_buyer_currencies(self):
        """One merchant statement can reconcile customers from several countries."""
        rows = [("Charge", "100.00", ""), ("Google fee", "-15.00", ""),
                {"Description": "GPA.456", "Buyer Currency": "JPY", "Amount (Merchant Currency)": "50.00"},
                {"Description": "GPA.456", "Buyer Currency": "JPY", "Transaction Type": "Google fee", "Amount (Merchant Currency)": "-5.00"}]
        self.assertEqual(self.report(rows), [("GPA.123", "credits_100", "settle", 8500),
                                            ("GPA.456", "credits_100", "settle", 4500)])


class Cursor:
    """Return a prescribed database row while recording meaningful operator boundaries separately."""

    def __init__(self, row):
        """Store the response expected by one query."""
        self.row = row

    def fetchone(self):
        """Expose one response in the same shape as a database cursor."""
        return self.row


class Database:
    """Capture parameterized database calls without requiring production credentials."""

    def __init__(self, responses):
        """Set ordered query responses and an initially empty call log."""
        self.responses = iter(responses)
        self.calls = []

    def execute(self, query, parameters=None):
        """Record each call and return the next deliberately supplied database response."""
        self.calls.append((query, parameters))
        return Cursor(next(self.responses))


class Operator(StatementCase):
    """Protect verified receipt matching, state-machine usage and test/live output separation."""

    def test_import_matches_exact_verified_sku_and_forwards_currency(self):
        """A different 100-credit product ID cannot reconcile an existing receipt merely by quantity."""
        path = self.statement([("Charge", "100.00", ""), ("Google fee", "-15.00", "")])
        db = Database([("hash", 100, "credits_100"), None])
        self.assertEqual(settlement.import_earnings(db, path, "CZK", 2, dict),
                         {"currency": "CZK", "settled": 1, "voided": 0})
        self.assertEqual(db.calls[-1][1], ("settle", {"order": "GPA.123", "hash": "hash", "net": 8500, "currency": "CZK"}))
        for receipt in (None, ("hash", 50, "credits_100"), ("hash", 100, "credits_100_czk")):
            db = Database([receipt])
            with self.subTest(receipt=receipt), self.assertRaises(ValueError):
                settlement.import_earnings(db, path, "CZK", 2, dict)
            self.assertEqual(len(db.calls), 1)

    def test_whole_report_validates_before_database_changes(self):
        """An invalid later order prevents even the first valid order from being written."""
        path = self.statement([("Charge", "100.00", ""), ("Google fee", "-15.00", ""),
                               {"Description": "GPA.456", "Amount (Merchant Currency)": "1.001"}])
        db = Database([])
        with self.assertRaises(ValueError):
            settlement.import_earnings(db, path, "CZK", 2, dict)
        self.assertEqual(db.calls, [])

    def test_test_ledger_cannot_produce_live_operations(self):
        """Every money mutation requires either the live environment or explicit isolated rehearsal."""
        for action in ("payout-batch", "record-paid", "record-failed", "record-nature", "import-earnings", "verify-recipient"):
            with self.subTest(action=action), self.assertRaises(ValueError):
                settlement.environment_guard("test", "test", False, action)
        with self.assertRaises(ValueError):
            settlement.environment_guard("live", "live", True, "payout-batch")
        with self.assertRaises(ValueError):
            settlement.environment_guard("off", "test", True, "payout-batch")
        with self.assertRaises(ValueError):
            settlement.environment_guard("test", "test", True, "record-nature")

    def test_paused_store_keeps_historical_bookkeeping_but_not_new_instructions(self):
        """A store pause cannot force reactivation just to record an existing payment outcome."""
        for action in ("import-earnings", "record-paid", "record-failed", "reject-payout"):
            with self.subTest(action=action):
                settlement.environment_guard("off", "live", False, action)
                settlement.environment_guard("off", "test", True, action)
                with self.assertRaises(ValueError):
                    settlement.environment_guard("off", "test", False, action)
                with self.assertRaises(ValueError):
                    settlement.environment_guard("off", "live", True, action)
                with self.assertRaises(ValueError):
                    settlement.environment_guard("off", None, False, action)
        for action in ("payout-batch", "verify-recipient", "record-nature"):
            with self.subTest(action=action), self.assertRaises(ValueError):
                settlement.environment_guard("off", "live", False, action)
        for action in ("recipient-queue", "payouts", "nature-balance"):
            settlement.environment_guard("off", "live", False, action)
            settlement.environment_guard("off", "test", True, action)

    def test_rehearsal_export_is_json_and_uses_private_state_machine(self):
        """Simulation transitions never produce a bank-ready CSV, even with a destination present."""
        args = settlement.parser().parse_args(["--rehearsal", "payout-batch", "2020-01-01"])
        payload = {"currency": "GBP", "currencyExponent": 2,
                   "items": [{"id": "payout-1", "destination": "TEST:recipient", "amount": 12345,
                              "currency": "GBP", "status": "exported", "paidAt": None}]}
        db = Database([("test", "test", "GBP", 2), (payload,)])
        result = settlement.run(db, args, dict)
        self.assertEqual(db.calls[-1][1], ("export", {"month": "2020-01-01", "rehearsal": True}))
        out = io.StringIO()
        settlement.display(result, args.action, out)
        actual = json.loads(out.getvalue())
        self.assertTrue(actual["rehearsal"])
        self.assertFalse(actual["bankInstructions"])
        self.assertEqual(actual["environment"], "test")
        self.assertNotIn("payout_id,verified_destination", out.getvalue())

    def test_live_export_contains_only_unpaid_exported_instructions(self):
        """Paid history cannot be mistaken for another bank instruction when an operator exports again."""
        result = {"environment": "live", "rehearsal": False, "bankInstructions": True,
                  "currency": "GBP", "currencyExponent": 2, "items": [
                      {"id": "stable-outstanding-id", "destination": "verified-ref", "amount": 12345,
                       "currency": "GBP", "status": "exported", "paidAt": None},
                      {"id": "already-paid-id", "destination": "paid-ref", "amount": 10000,
                       "currency": "GBP", "status": "paid", "paidAt": "2020-02-01T10:00:00Z"}]}
        out = io.StringIO()
        settlement.display(result, "payout-batch", out)
        rows = list(csv.DictReader(io.StringIO(out.getvalue())))
        self.assertEqual(rows, [{"payout_id": "stable-outstanding-id", "verified_destination": "verified-ref", "amount": "123.45",
                                "currency": "GBP", "status": "exported", "paid_at": ""}])
        self.assertNotIn("CZK", out.getvalue())
        self.assertNotIn("already-paid-id", out.getvalue())
        repeated = io.StringIO()
        settlement.display(result, "payout-batch", repeated)
        self.assertEqual(repeated.getvalue(), out.getvalue())

    def test_paid_only_batch_has_no_instructions_but_history_remains_available(self):
        """Filtering actionable output does not erase confirmed payment history or rehearsal evidence."""
        paid = {"id": "already-paid-id", "destination": "paid-ref", "amount": 10000,
                "currency": "GBP", "status": "paid", "paidAt": "2020-02-01T10:00:00Z"}
        result = {"environment": "live", "rehearsal": False, "bankInstructions": True,
                  "currency": "GBP", "currencyExponent": 2, "items": [paid]}
        bank = io.StringIO()
        settlement.display(result, "payout-batch", bank)
        self.assertEqual(list(csv.DictReader(io.StringIO(bank.getvalue()))), [])
        history = io.StringIO()
        settlement.display({**result, "bankInstructions": False}, "payouts", history)
        self.assertEqual(json.loads(history.getvalue())["items"], [paid])
        rehearsal = io.StringIO()
        settlement.display({**result, "environment": "test", "rehearsal": True, "bankInstructions": False},
                           "payout-batch", rehearsal)
        self.assertEqual(json.loads(rehearsal.getvalue())["items"], [paid])

    def test_invalid_export_produces_no_partial_bank_file(self):
        """An unexpected state or currency fails before the first bank instruction is written."""
        result = {"environment": "live", "rehearsal": False, "bankInstructions": True,
                  "currency": "EUR", "currencyExponent": 2,
                  "items": [{"id": "one", "destination": "ref", "amount": 100,
                             "currency": "EUR", "status": "exported"},
                            {"id": "two", "destination": "ref", "amount": 100,
                             "currency": "GBP", "status": "exported"}]}
        out = io.StringIO()
        with self.assertRaises(ValueError):
            settlement.display(result, "payout-batch", out)
        self.assertEqual(out.getvalue(), "")
        result["items"][1].update(currency="EUR", paidAt="2020-02-01T10:00:00Z")
        with self.assertRaises(ValueError):
            settlement.display(result, "payout-batch", out)
        self.assertEqual(out.getvalue(), "")

    def test_failed_payment_requires_explicit_nonpayment_confirmation(self):
        """A transient or uncertain transfer cannot free its reservation through an accidental command."""
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            settlement.parser().parse_args(["record-failed", "payout", "transfer_failed"])
        args = settlement.parser().parse_args(["record-failed", "payout", "transfer_failed", "--confirmed-unpaid"])
        self.assertEqual(settlement.admin_arguments(args),
                         ("fail", {"payout": "payout", "reason": "transfer_failed", "confirmedUnpaid": True}))

    def test_verification_uses_request_id_and_masked_provider_label(self):
        """Verification acts on a specific onboarding request instead of accepting a client assertion."""
        args = settlement.parser().parse_args(["verify-recipient", "request", "provider-ref", "Account ending 1234"])
        self.assertEqual(settlement.admin_arguments(args),
                         ("verify_recipient", {"requestId": "request", "reference": "provider-ref", "label": "Account ending 1234"}))

    def test_only_completed_months_can_be_exported(self):
        """The operator cannot export an in-progress month or an ambiguous mid-month date."""
        for month in (date.today().replace(day=1).isoformat(), "2020-01-02"):
            args = settlement.parser().parse_args(["payout-batch", month])
            with self.subTest(month=month), self.assertRaises(ValueError):
                settlement.admin_arguments(args)

    def test_offline_validation_needs_explicit_merchant_currency(self):
        """Report validation requires no database driver and never claims settlement occurred."""
        path = self.statement([("Charge", "100.00", ""), ("Google fee", "-15.00", "")], merchant="EUR")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            settlement.main(["validate-earnings", str(path), "--currency", "EUR"])
        result = json.loads(out.getvalue())
        self.assertTrue(result["validated"])
        self.assertFalse(result["databaseChanged"])
        self.assertFalse(result["bankInstructions"])
        self.assertEqual(result["currency"], "EUR")


if __name__ == "__main__":
    unittest.main()
