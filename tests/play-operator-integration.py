"""Exercise the real Python operator against only the disposable local payment database."""
import csv
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4
import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'scripts/play/settlement.py'
assert os.environ['PGDATABASE'] == 'angler_payment_test'

def operation(*arguments, succeeds=True):
    """Execute the shipped CLI with inherited disposable database connection settings."""
    result = subprocess.run([sys.executable, str(CLI), *arguments], capture_output=True, text=True, timeout=20)
    if succeeds:
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)
    assert result.returncode != 0, 'Operation unexpectedly succeeded: ' + str(arguments)
    assert not result.stdout, 'Failed operation emitted instructions or success'
    return result.stderr


def commerce(actor, operation, arguments=None):
    """Use the same actor-bound commerce function as the application."""
    with psycopg.connect('') as db:
        db.execute('set local role authenticated')
        db.execute("select set_config('request.jwt.claim.sub',%s,true)", (str(actor),))
        return db.execute('select public.angler_commerce(%s,%s)', (operation, Jsonb(arguments or {}))).fetchone()[0]


def report(path, rows):
    """Write synthetic Google-format rows, optionally overriding each order and product."""
    with path.open('w', encoding='utf-16', newline='') as output:
        writer = csv.writer(output)
        writer.writerow(['Package ID','SKU ID','Description','Transaction Type','Refund Type','Merchant Currency','Buyer Currency','Amount (Merchant Currency)'])
        for kind, amount, refund, *receipt in rows:
            receipt_order, sku = receipt or (order, 'credits_100')
            writer.writerow(['app.anglers.journal',sku,receipt_order,kind,refund,'CZK','GBP',amount])

seller, buyer = uuid4(), uuid4()
receipt_hash = hashlib.sha256(str(uuid4()).encode()).hexdigest()
order = 'GPA.OPERATORS.' + uuid4().hex
with psycopg.connect('') as db:
    assert db.execute('select current_database()').fetchone()[0] == 'angler_payment_test'
    db.execute("update angler_commerce.settings set mode='test'")
    baseline_nature = db.execute('select coalesce(sum(nature_halers),0)::bigint from angler_commerce.distribution').fetchone()[0]
    document_revision = db.execute('select angler_private.document_revision()').fetchone()[0]
    for actor in (seller,buyer):
        db.execute('insert into auth.users(id,email_confirmed_at) values(%s,now())', (actor,))
        db.execute('set local role authenticated')
        db.execute("select set_config('request.jwt.claim.sub',%s,true)", (str(actor),))
        db.execute("select public.angler_register(%s,%s,%s,'1980-01-01')",
                   ('CLI '+str(actor)[:8],document_revision,document_revision))
        db.execute('reset role')
    db.execute("select public.angler_play_receipt('credit',%s)", (Jsonb({'holder':str(buyer),'hash':receipt_hash,'sku':'credits_100','mode':'test','order':order}),))

first = None
for number in range(3):
    offer = str(uuid4())
    first = first or offer
    commerce(seller,'publish',{'offer_id':offer,'expected_revision':0,'draft':{'title':'Operator flow '+str(number),'species':'Esox lucius','access':'shore','day':'2026-01-01','water':None,'technique':'Retrieve across the current.','price':100,'limit':None}})
commerce(buyer,'buy',{'offer':first,'revision':1,'price':100,'paid':90})
wallet = commerce(seller,'status')
assert wallet['earned'] == 0 and wallet['pendingCredits'] == 90

with tempfile.TemporaryDirectory() as folder:
    path = Path(folder)/'earnings.csv'
    report(path,[('Charge','250.00',''),('Google fee','-20.00','')])
    operation('import-earnings',str(path),succeeds=False)
    imported = operation('--rehearsal','import-earnings',str(path))
    assert imported['settled'] == 1 and imported['rehearsal'] and not imported['bankInstructions']
    assert commerce(seller,'status')['earned'] == 17595
    profile = commerce(seller,'payout_profile',{'country':'GB'})['recipient']
    queue = operation('recipient-queue')
    assert any(item['requestId'] == profile['requestId'] for item in queue['items'])
    operation('verify-recipient',profile['requestId'],'bank:live','Bank ending 1234',succeeds=False)
    operation('--rehearsal','verify-recipient',profile['requestId'],'TEST:provider:'+str(seller),'UK account ending 1234')
    request = commerce(seller,'payout')['payoutHistory'][0]['id']
    with psycopg.connect('') as db:
        month = db.execute("select (date_trunc('month',now())-interval '1 month')::date").fetchone()[0].isoformat()
        db.execute("update angler_commerce.payouts set requested_at=%s::date+interval '1 day' where id=%s", (month,request))
        db.execute('update angler_commerce.settings set void_checked_at=now()')
    operation('payout-batch',month,succeeds=False)
    exported = operation('--rehearsal','payout-batch',month)
    assert exported['rehearsal'] and not exported['bankInstructions']
    assert any(item['id'] == request and item['amount'] == 17595 for item in exported['items'])
    assert operation('--rehearsal','payout-batch',month) == exported
    with psycopg.connect('') as db:
        db.execute("update angler_commerce.settings set mode='off'")
    operation('--rehearsal','payout-batch',month,succeeds=False)
    failed = operation('--rehearsal','record-failed',request,'transfer_failed','--confirmed-unpaid')
    assert failed['earned'] == 17595 and failed['requested'] == 0
    with psycopg.connect('') as db:
        db.execute("update angler_commerce.settings set mode='test'")
    replacement = commerce(seller,'payout')['payoutHistory'][0]['id']
    assert replacement != request
    with psycopg.connect('') as db:
        db.execute("update angler_commerce.payouts set requested_at=%s::date+interval '2 days' where id=%s", (month,replacement))
    exported = operation('--rehearsal','payout-batch',month)
    assert any(item['id'] == replacement for item in exported['items'])
    assert not any(item['id'] == request for item in exported['items'])
    with psycopg.connect('') as db:
        db.execute("update angler_commerce.settings set mode='off'")
    operation('record-paid',replacement,'bank:live',succeeds=False)
    paid = operation('--rehearsal','record-paid',replacement,'TEST:bank:'+replacement)
    assert paid['paid'] == 17595 and paid['requested'] == 0
    assert operation('--rehearsal','record-paid',replacement,'TEST:bank:'+replacement)['paid'] == 17595
    nature = operation('nature-balance')
    assert nature['allocated'] - baseline_nature == 1035
    operation('--rehearsal','record-nature','TEST:transfer','Nature test','1035',date.today().isoformat(),succeeds=False)
    report(path,[('Charge refund','-250.00','Full')])
    refunded = operation('--rehearsal','import-earnings',str(path))
    assert refunded['voided'] == 1
    wallet = commerce(seller,'status')
    assert wallet['earned'] == -17595 and wallet['paid'] == 17595
    assert {item['status'] for item in wallet['payoutHistory']} == {'failed','paid'}
    assert operation('nature-balance')['allocated'] == baseline_nature
    assert any(item['id'] == replacement for item in operation('payouts','--status','paid')['items'])

    # A verified refund can arrive before the original monthly earnings report.
    # Reconciliation must retain that net basis for audit without reviving the credits
    # or blocking unrelated paid orders in the same complete statement.
    refunded_order = 'GPA.EARLY.REFUND.' + uuid4().hex
    unrelated_order = 'GPA.UNRELATED.' + uuid4().hex
    refunded_hash = hashlib.sha256(refunded_order.encode()).hexdigest()
    unrelated_hash = hashlib.sha256(unrelated_order.encode()).hexdigest()
    with psycopg.connect('') as db:
        for actor, sku, receipt_order, token_hash in (
            (buyer, 'credits_100', refunded_order, refunded_hash),
            (seller, 'credits_50', unrelated_order, unrelated_hash),
        ):
            # Already purchased deliveries can finish even while the storefront is paused.
            db.execute("select public.angler_play_receipt('credit',%s)",
                       (Jsonb({'holder':str(actor),'hash':token_hash,'sku':sku,'mode':'test','order':receipt_order}),))
        db.execute("update angler_commerce.settings set mode='test'")
    commerce(buyer,'buy',{'offer':first,'revision':1,'price':100,'paid':90})
    assert commerce(seller,'status')['pendingCredits'] == 90
    with psycopg.connect('') as db:
        db.execute("update angler_commerce.settings set mode='off'")
        db.execute("select public.angler_play_receipt('void',%s)", (Jsonb({'hash':refunded_hash}),))
    assert commerce(buyer,'status')['balance'] == 10
    assert commerce(seller,'status')['pendingCredits'] == 0
    statement_rows = [
        ('Charge','250.00','',refunded_order,'credits_100'),
        ('Google fee','-20.00','',refunded_order,'credits_100'),
        ('Charge','120.00','',unrelated_order,'credits_50'),
        ('Google fee','-20.00','',unrelated_order,'credits_50'),
    ]
    report(path,statement_rows)
    assert operation('--rehearsal','import-earnings',str(path))['settled'] == 2
    with psycopg.connect('') as db:
        before = db.execute('select order_ref,voided,net_halers,settled_at from angler_commerce.lots where order_ref=any(%s) order by order_ref',
                            ([refunded_order,unrelated_order],)).fetchall()
    assert operation('--rehearsal','import-earnings',str(path))['settled'] == 2
    with psycopg.connect('') as db:
        after = db.execute('select order_ref,voided,net_halers,settled_at from angler_commerce.lots where order_ref=any(%s) order by order_ref',
                           ([refunded_order,unrelated_order],)).fetchall()
        assert before == after
        assert [(row[1],row[2]) for row in after] == [(True,23000),(False,10000)]
        assert db.execute('select count(*) from angler_commerce.remaining where token_hash=%s', (refunded_hash,)).fetchone()[0] == 0
    assert commerce(buyer,'status')['balance'] == 10
    assert commerce(seller,'status')['balance'] == 60
    assert commerce(seller,'status')['earned'] == -17595
    assert operation('nature-balance')['allocated'] == baseline_nature
    report(path,[('Charge','250.01','',refunded_order,'credits_100'),*statement_rows[1:]])
    assert 'Settlement differs' in operation('--rehearsal','import-earnings',str(path),succeeds=False)
print(json.dumps({'passed':True,'database':'angler_payment_test','googleResponses':'synthetic','realProviderTransfers':False,'flow':['GBP report to CZK merchant ledger','verified recipient','rehearsal export','confirmed failure and fresh retry','paused-store paid/failure bookkeeping','rehearsal paid idempotency','conservation allocation','full refund with negative carry','refund before original statement with unrelated order and idempotent replay']}))
