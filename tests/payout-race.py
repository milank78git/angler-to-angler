"""Exercise payout and refund races in the disposable committed PostgreSQL fixture."""
import concurrent.futures
import json
import os
import subprocess
import time
import uuid


def sql(statement, name="payout-fixture"):
    """Run one bounded database session with an observable application name."""
    return subprocess.run(
        ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"],
        input=statement, text=True, capture_output=True,
        env={**os.environ, "PGAPPNAME": name}, timeout=15,
    )


def success(result):
    """Expose SQL errors immediately rather than treating a failed race as success."""
    if result.returncode:
        raise AssertionError(result.stderr)
    return result.stdout.strip()


def quote(value):
    """Quote fixture-owned values as SQL literals without shell interpolation."""
    return "'" + str(value).replace("'", "''") + "'"


def payload(value):
    """Encode structured fixture arguments as a single PostgreSQL JSON value."""
    return quote(json.dumps(value)) + "::jsonb"


def as_user(actor):
    """Enter the same authenticated subject context as the application RPC."""
    return "begin; set local role authenticated; set local \"request.jwt.claim.sub\"=" + quote(actor) + "; "


def commerce(actor, operation, args=None):
    """Build an actor-bound operation while leaving its transaction open for a race."""
    return as_user(actor) + "select public.angler_commerce(" + quote(operation) + "," + payload(args or {}) + ");"


def admin(operation, args):
    """Build a private operator transition inside an explicit transaction."""
    return "begin; select angler_commerce.payout_admin(" + quote(operation) + "," + payload(args) + ");"


def overlap(first, second, expected=None):
    """Start the competitor only after the first transaction demonstrably holds its locks."""
    with concurrent.futures.ThreadPoolExecutor() as pool:
        holder = pool.submit(sql, first + "select pg_sleep(2); commit;", "payout-holder")
        for _ in range(100):
            if success(sql("select exists(select from pg_stat_activity where "
                           "application_name='payout-holder' and wait_event='PgSleep');")) == "t":
                break
            time.sleep(0.02)
        else:
            raise AssertionError("First transaction did not acquire its financial locks")
        result = sql(second + "commit;")
        success(holder.result())
        if expected is None:
            return success(result)
        if result.returncode == 0 or expected not in result.stderr:
            raise AssertionError("Unexpected competing financial operation: " + result.stderr)
        return None


assert success(sql("select current_database();")) == "angler_fixture"
success(sql("update angler_commerce.settings set mode='test',void_checked_at=now();"))
seller, buyer, second_buyer = (str(uuid.uuid4()) for _ in range(3))
document_revision = success(sql("select angler_private.document_revision();"))
for actor in (seller, buyer, second_buyer):
    success(sql("insert into auth.users(id,email_confirmed_at) values(" + quote(actor) + ",now());" +
                as_user(actor) + "select public.angler_register(" + quote("Payout " + actor[:8]) +
                "," + quote(document_revision) + "," + quote(document_revision) + ",'1980-01-01'); commit;"))
offers = [str(uuid.uuid4()) for _ in range(3)]
for offer in offers:
    draft = {"title": "Payout race", "species": "Esox lucius", "access": "shore", "day": "2026-01-01",
             "technique": "Try the shaded current.", "water": None, "price": 100, "limit": None}
    success(sql(commerce(seller, "publish", {"offer_id": offer, "expected_revision": 0, "draft": draft}) + "commit;"))
profile = json.loads(success(sql(commerce(seller, "payout_profile", {"country": "GB"}) + "commit;")))
success(sql(admin("verify_recipient", {"requestId": profile["recipient"]["requestId"],
            "reference": "TEST:race:" + seller, "label": "Test UK account"}) + "commit;"))


def fund_purchase(actor, offer):
    """Create a settled canonical pack and buy a tip through the public dispatcher."""
    receipt = {"holder": actor, "sku": "credits_100", "mode": "test",
               "order": "GPA.RACE." + str(uuid.uuid4()), "hash": uuid.uuid4().hex + uuid.uuid4().hex}
    success(sql("select public.angler_play_receipt('credit'," + payload(receipt) + ");" +
                "select public.angler_play_receipt('settle'," + payload({**receipt, "net": 20000, "currency": "CZK"}) + ");"))
    success(sql(commerce(actor, "buy", {"offer": offer, "revision": 1, "price": 100, "paid": 90}) + "commit;"))
    return receipt


def active_request():
    """Resolve the one active reservation after the transaction has committed."""
    return success(sql("select id from angler_commerce.payouts where author=" + quote(seller) + " and status='requested';"))


def backdate(payout):
    """Move only a disposable fixture request into the completed export month."""
    success(sql("update angler_commerce.payouts set requested_at=date_trunc('month',now())-interval '1 month'+interval '1 day'"
                " where id=" + quote(payout) + ";"))


def refund(receipt):
    """Build a receipt reversal that uses the production financial lock path."""
    return "begin; select public.angler_play_receipt('void'," + payload(receipt) + ");"


closed_month = success(sql("select (date_trunc('month',now())-interval '1 month')::date;"))
export = admin("export", {"month": closed_month, "rehearsal": True})
first_receipt = fund_purchase(buyer, offers[0])
overlap(commerce(seller, "payout"), commerce(seller, "payout"))
assert success(sql("select count(*) from angler_commerce.payouts where author=" + quote(seller) +
                   " and status='requested';")) == "1"
first = active_request()
backdate(first)
overlap(commerce(seller, "cancel_payout", {"payout": first}), export)
assert success(sql("select status from angler_commerce.payouts where id=" + quote(first) + ";")) == "cancelled"

success(sql(commerce(seller, "payout") + "commit;"))
second = active_request()
backdate(second)
overlap(export, commerce(seller, "cancel_payout", {"payout": second}), "PT409")
assert success(sql("select status from angler_commerce.payouts where id=" + quote(second) + ";")) == "exported"
success(sql(admin("fail", {"payout": second, "reason": "transfer_failed", "confirmedUnpaid": True,
                          "rehearsal": True}) + "commit;"))

# A refund that owns the author's lock must be observed by the waiting request.
overlap(refund(first_receipt), commerce(seller, "payout"), "PT422")
assert active_request() == ""
second_receipt = fund_purchase(second_buyer, offers[1])
success(sql(commerce(seller, "payout") + "commit;"))
third = active_request()
backdate(third)
overlap(refund(second_receipt), export)
assert success(sql("select status||':'||reason from angler_commerce.payouts where id=" + quote(third) + ";")) == "rejected:balance_changed"
wallet = json.loads(success(sql(commerce(seller, "status") + "commit;")))
assert wallet["earned"] == 0 and wallet["requested"] == 0 and wallet["paid"] == 0
assert len(wallet["payoutHistory"]) == 3
print("Payout request, cancellation/export and refund/export races passed")
