"""Reconcile Play credits and manage verified recipients and auditable payouts."""
import argparse
import csv
from datetime import date
from decimal import Decimal
import io
import json
from pathlib import Path
import re
import sys

PACKAGE = "app.anglers.journal"
SKU_CREDITS = {
    "credits_50": 50, "credits_100": 100,
    "credits_50_czk": 50, "credits_100_czk": 100,
}
SKUS = frozenset(SKU_CREDITS)
SETTLEMENT_CURRENCIES = {"CZK": 2, "EUR": 2, "GBP": 2, "USD": 2}
MAX_MINOR = 9_007_199_254_740_991
# The existing per-pack net column remains a PostgreSQL integer; aggregates use bigint.
MAX_PACK_NET_MINOR = 2_147_483_647
PROFILE_STATES = ("pending", "verified", "rejected", "suspended")
PAYOUT_STATES = ("requested", "exported", "paid", "cancelled", "rejected", "failed")
RECIPIENT_REASONS = (
    "verification_required", "details_mismatch", "unsupported_destination", "recipient_unavailable",
)
REJECTION_REASONS = ("recipient_required", "recipient_changed", "balance_changed", "operator_rejected")
FAILURE_REASONS = ("transfer_failed", "destination_rejected")
REQUIRED_COLUMNS = {
    "Package ID", "SKU ID", "Description", "Transaction Type", "Refund Type",
    "Merchant Currency", "Buyer Currency", "Amount (Merchant Currency)",
}
TRANSACTION_SIGNS = {
    "Charge": 1, "Google fee": -1, "Tax": -1,
    "Charge refund": -1, "Google fee refund": 1, "Tax refund": 1,
}


def currency_exponent(currency, exponent=None):
    """Accept only explicitly supported merchant currencies and their minor-unit scale."""
    expected = SETTLEMENT_CURRENCIES.get(currency)
    if expected is None or (exponent is not None and exponent != expected):
        raise ValueError("Unsupported settlement currency or minor-unit scale")
    return expected


def minor_amount(value, exponent):
    """Parse exact statement decimals, rejecting nonfinite values and fractional minor units."""
    text = value.strip() if isinstance(value, str) else ""
    if not re.fullmatch(r"[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?", text):
        raise ValueError("Invalid statement amount")
    # Bound input before Decimal arithmetic so its context cannot silently round long values.
    if len(text.replace(",", "")) > 24:
        raise ValueError("Statement amount is out of range")
    scaled = Decimal(text.replace(",", "")) * (10 ** exponent)
    if not scaled.is_finite() or scaled != scaled.to_integral_value() or abs(scaled) > MAX_MINOR:
        raise ValueError("Statement amount has unsupported precision or range")
    return int(scaled)


def earnings(path, currency="CZK", exponent=None):
    """Use Google's merchant amounts while keeping buyer currencies independent of credits."""
    scale = currency_exponent(currency, exponent)
    data = path.read_bytes()
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    reader = csv.DictReader(io.StringIO(data.decode(encoding)))
    headers = reader.fieldnames or []
    if len(headers) != len(set(headers)) or not REQUIRED_COLUMNS.issubset(headers):
        raise ValueError("Use the complete English Play earnings report with all required columns")
    totals = {}
    for row in reader:
        if None in row or any(row[column] is None for column in REQUIRED_COLUMNS):
            raise ValueError("Incomplete earnings row")
        if row["Package ID"] != PACKAGE:
            continue
        sku = row["SKU ID"]
        if sku not in SKUS:
            raise ValueError("Review an unrecognized product in this application's earnings report")
        order, kind = row["Description"].strip(), row["Transaction Type"]
        buyer_currency = row["Buyer Currency"]
        if not re.fullmatch(r"GPA\.[A-Za-z0-9.-]+", order):
            raise ValueError("Unrecognized Google order")
        if row["Merchant Currency"] != currency or not re.fullmatch(r"[A-Z]{3}", buyer_currency):
            raise ValueError("Statement currency does not match the configured merchant currency")
        if buyer_currency in {"XXX", "XTS"}:
            raise ValueError("Invalid buyer currency")
        if kind not in TRANSACTION_SIGNS:
            raise ValueError(f"Review unsupported transaction type {kind}")
        refund = row["Refund Type"]
        if refund == "Partial":
            raise ValueError("Review partial refund before settlement")
        if refund not in {"", "Full"} or (kind == "Charge refund" and refund != "Full"):
            raise ValueError("Review unconfirmed full refund before settlement")
        if refund and not kind.endswith("refund"):
            raise ValueError("Unexpected refund marker on a charge")
        amount = minor_amount(row["Amount (Merchant Currency)"], scale)
        if amount * TRANSACTION_SIGNS[kind] < 0 or (kind in {"Charge", "Charge refund"} and amount == 0):
            raise ValueError("Statement transaction has an unexpected sign")
        total = totals.setdefault(order, {"amount": 0, "kinds": [], "sku": sku, "buyer": buyer_currency})
        if total["sku"] != sku or total["buyer"] != buyer_currency:
            raise ValueError("An order contains multiple products or buyer currencies")
        total["amount"] += amount
        total["kinds"].append(kind)
    if not totals:
        raise ValueError("No credit-pack transactions found")
    for order, total in totals.items():
        amount, kinds, sku = total["amount"], total["kinds"], total["sku"]
        if kinds.count("Charge") > 1 or kinds.count("Charge refund") > 1:
            raise ValueError(f"Duplicate charge or refund for {order}")
        if "Charge refund" in kinds:
            yield order, sku, "void", None
        elif any(kind.endswith("refund") for kind in kinds):
            raise ValueError(f"Unmatched refund adjustment for {order}")
        elif kinds.count("Charge") == 1 and "Google fee" in kinds and 0 < amount <= MAX_PACK_NET_MINOR:
            yield order, sku, "settle", amount
        else:
            raise ValueError(f"Unmatched charge, fee or refund for {order}")


def amount_text(minor, exponent):
    """Format integer minor units exactly without introducing floating-point rounding."""
    if not isinstance(minor, int) or isinstance(minor, bool) or abs(minor) > MAX_MINOR:
        raise ValueError("Invalid ledger amount")
    return f"{Decimal(minor) / (10 ** exponent):.{exponent}f}"


def parser():
    """Expose explicit operator actions and an isolated, visibly marked rehearsal mode."""
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--rehearsal", action="store_true",
                        help="Use only a test ledger; print simulation JSON, never bank instructions")
    tasks = result.add_subparsers(dest="action", required=True)
    validate = tasks.add_parser("validate-earnings", help="Validate a report without connecting to a database")
    validate.add_argument("report", type=Path)
    validate.add_argument("--currency", choices=SETTLEMENT_CURRENCIES, required=True)
    load = tasks.add_parser("import-earnings")
    load.add_argument("report", type=Path)
    profiles = tasks.add_parser("recipient-queue")
    profiles.add_argument("--status", choices=PROFILE_STATES, default="pending")
    verify = tasks.add_parser("verify-recipient")
    verify.add_argument("request_id")
    verify.add_argument("provider_reference", help="Destination already verified with the payout provider")
    verify.add_argument("label", help="Masked description safe to show to the recipient")
    reject_recipient = tasks.add_parser("reject-recipient")
    reject_recipient.add_argument("request_id")
    reject_recipient.add_argument("reason", choices=RECIPIENT_REASONS)
    suspend = tasks.add_parser("suspend-recipient")
    suspend.add_argument("author")
    suspend.add_argument("reason", choices=RECIPIENT_REASONS)
    payouts = tasks.add_parser("payouts")
    payouts.add_argument("--status", choices=PAYOUT_STATES)
    batch = tasks.add_parser("payout-batch")
    batch.add_argument("month", type=date.fromisoformat, help="First day of a closed month")
    paid = tasks.add_parser("record-paid")
    paid.add_argument("payout_id")
    paid.add_argument("bank_reference")
    reject = tasks.add_parser("reject-payout")
    reject.add_argument("payout_id")
    reject.add_argument("reason", choices=REJECTION_REASONS)
    failed = tasks.add_parser("record-failed")
    failed.add_argument("payout_id")
    failed.add_argument("reason", choices=FAILURE_REASONS)
    failed.add_argument("--confirmed-unpaid", action="store_true", required=True,
                        help="The provider has confirmed that this instruction did not pay the recipient")
    tasks.add_parser("nature-balance")
    sent = tasks.add_parser("record-nature")
    sent.add_argument("bank_reference")
    sent.add_argument("partner")
    sent.add_argument("minor_units", type=int, help="Integer minor units of the configured settlement currency")
    sent.add_argument("paid_at", type=date.fromisoformat)
    return result


def environment_guard(mode, environment, rehearsal, action):
    """Keep bank initiation active-only while permitting honest bookkeeping during a storefront pause."""
    if rehearsal and environment != "test":
        raise ValueError("Rehearsal requires a separate, activated test ledger")
    if action in {"recipient-queue", "payouts", "nature-balance"}:
        return
    if rehearsal and action == "record-nature":
        raise ValueError("A rehearsal cannot record an actual conservation transfer")
    expected = "test" if rehearsal else "live"
    historical = action in {"import-earnings", "record-paid", "record-failed", "reject-payout"}
    if environment != expected or not (mode == expected or (mode == "off" and historical)):
        raise ValueError("This operation requires the matching active ledger; use --rehearsal for isolated test data")


def admin_arguments(args):
    """Map validated CLI actions to the private payout state machine without direct table mutations."""
    operations = {
        "recipient-queue": ("profiles", {"status": getattr(args, "status", None)}),
        "payouts": ("payouts", {"status": getattr(args, "status", None)}),
    }
    if args.action in operations:
        operation, parameters = operations[args.action]
        return operation, {key: value for key, value in parameters.items() if value is not None}
    if args.action == "verify-recipient":
        return "verify_recipient", {"requestId": args.request_id, "reference": args.provider_reference, "label": args.label}
    if args.action == "reject-recipient":
        return "reject_recipient", {"requestId": args.request_id, "reason": args.reason}
    if args.action == "suspend-recipient":
        return "suspend_recipient", {"author": args.author, "reason": args.reason}
    if args.action == "payout-batch":
        if args.month.day != 1 or args.month >= date.today().replace(day=1):
            raise ValueError("Select a completed month")
        return "export", {"month": args.month.isoformat()}
    if args.action == "record-paid":
        return "paid", {"payout": args.payout_id, "reference": args.bank_reference}
    if args.action == "reject-payout":
        return "reject", {"payout": args.payout_id, "reason": args.reason}
    if args.action == "record-failed":
        if not args.confirmed_unpaid:
            raise ValueError("Confirm with the provider that this payout was not paid")
        return "fail", {"payout": args.payout_id, "reason": args.reason, "confirmedUnpaid": True}
    raise ValueError("Unknown payout operation")


def import_earnings(db, report, currency, exponent, jsonb):
    """Match each reported product to a server-verified receipt before applying the full report atomically."""
    rows = list(earnings(report, currency, exponent))
    counts = {"settled": 0, "voided": 0}
    for order, sku, action, minor in rows:
        receipt = db.execute(
            "select token_hash,units,product_id from angler_commerce.lots where order_ref=%s and source='google'",
            (order,),
        ).fetchone()
        if not receipt or receipt[1] != SKU_CREDITS[sku] or receipt[2] != sku:
            raise ValueError(f"Missing or mismatched verified receipt for {order}")
        db.execute("select angler_commerce.receipt(%s,%s)",
                   (action, jsonb({"order": order, "hash": receipt[0], "net": minor, "currency": currency})))
        counts["settled" if action == "settle" else "voided"] += 1
    return {"currency": currency, **counts}


def nature(db, args, currency, exponent):
    """Report or record only reconciled conservation allocations using exact minor-unit arithmetic."""
    db.execute("select pg_advisory_xact_lock(37912017)")
    allocated = db.execute("select coalesce(sum(nature_halers),0)::bigint from angler_commerce.distribution").fetchone()[0]
    transferred = db.execute("select coalesce(sum(halers),0)::bigint from angler_commerce.nature_transfers").fetchone()[0]
    if args.action == "record-nature":
        if not args.bank_reference.strip() or args.bank_reference.startswith("TEST:") or not args.partner.strip():
            raise ValueError("An actual bank reference and conservation beneficiary are required")
        if args.paid_at > date.today():
            raise ValueError("A completed transfer cannot have a future date")
        expected = (args.partner, args.minor_units, args.paid_at)
        existing = db.execute("select partner,halers,paid_at from angler_commerce.nature_transfers where bank_reference=%s",
                              (args.bank_reference,)).fetchone()
        if existing and existing != expected:
            raise ValueError("Bank reference already recorded with different details")
        if not existing:
            if args.minor_units <= 0 or args.minor_units > MAX_MINOR or args.minor_units > allocated - transferred:
                raise ValueError("Transfer exceeds available allocation")
            db.execute("insert into angler_commerce.nature_transfers(bank_reference,partner,halers,paid_at) values(%s,%s,%s,%s)",
                       (args.bank_reference, *expected))
            transferred += args.minor_units
    return {"currency": currency, "currencyExponent": exponent,
            "allocated": allocated, "sent": transferred, "remaining": allocated - transferred}


def run(db, args, jsonb):
    """Execute one guarded transaction and return an outcome to display only after its commit succeeds."""
    mode, environment, currency, exponent = db.execute(
        "select mode,environment,settlement_currency,currency_exponent from angler_commerce.settings"
    ).fetchone()
    currency_exponent(currency, exponent)
    environment_guard(mode, environment, args.rehearsal, args.action)
    if args.action == "import-earnings":
        result = import_earnings(db, args.report, currency, exponent, jsonb)
    elif args.action in {"nature-balance", "record-nature"}:
        result = nature(db, args, currency, exponent)
    else:
        operation, parameters = admin_arguments(args)
        if args.rehearsal:
            parameters["rehearsal"] = True
        result = db.execute("select angler_commerce.payout_admin(%s,%s)", (operation, jsonb(parameters))).fetchone()[0]
    return {**result, "environment": environment, "rehearsal": args.rehearsal,
            "bankInstructions": args.action == "payout-batch" and not args.rehearsal}


def display(result, action, stream=None):
    """Emit only unpaid exported instructions as live CSV; history and rehearsals remain JSON."""
    stream = stream or sys.stdout
    if action == "payout-batch" and not result["rehearsal"]:
        if result["environment"] != "live" or not result["bankInstructions"]:
            raise ValueError("Bank instructions require a live ledger")
        currency = result["currency"]
        exponent = currency_exponent(currency, result["currencyExponent"])
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["payout_id", "verified_destination", "amount", "currency", "status", "paid_at"])
        for item in result["items"]:
            if item["currency"] != currency or item["status"] not in {"exported", "paid"}:
                raise ValueError("Unexpected payout export state or currency")
            if item["status"] == "paid":
                continue
            if item.get("paidAt"):
                raise ValueError("Exported payout already has a payment confirmation")
            writer.writerow([item["id"], item["destination"], amount_text(item["amount"], exponent),
                             currency, item["status"], ""])
        stream.write(output.getvalue())
    else:
        print(json.dumps(result, ensure_ascii=False, sort_keys=True), file=stream)


def main(argv=None):
    """Use the operator's libpq connection and print no success or payout output before commit."""
    args = parser().parse_args(argv)
    if args.action == "validate-earnings":
        rows = list(earnings(args.report, args.currency))
        print(json.dumps({"currency": args.currency, "orders": len(rows), "validated": True,
                          "databaseChanged": False, "bankInstructions": False}))
        return
    import psycopg
    from psycopg.types.json import Jsonb
    # libpq resolves the database from the operator's private PGSERVICE / PG* configuration.
    with psycopg.connect("") as db:
        result = run(db, args, Jsonb)
    display(result, args.action)


if __name__ == "__main__":
    main()
