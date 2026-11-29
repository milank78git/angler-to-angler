\ir ../supabase/migrations/20261128163012_international_credits_and_payouts.sql

-- Existing unexported reservations must not strand funds without a payee.
select pg_temp.check_that(not exists(select from angler_commerce.payouts
  where status='requested' and recipient_request_id is null),'Migration retained an orphan reservation');
select pg_temp.check_that(not has_table_privilege('authenticated','angler_commerce.payout_profiles','select')
  and not has_function_privilege('authenticated','angler_commerce.payout_admin(text,jsonb)','execute')
  and not has_function_privilege('anon','angler_commerce.request_payout_profile(uuid,jsonb)','execute')
  and not has_function_privilege('authenticated','angler_commerce.cancel_payout(uuid,uuid)','execute'),
  'Payout internals exposed to clients');

update angler_commerce.settings set mode='test';
insert into auth.users select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,now()
  from generate_series(920,924) n;
set local role authenticated;
do $$begin
  for n in 920..924 loop
    perform pg_temp.as_user(n);
    perform public.angler_register('Commerce '||n,'2026-11-26.2','2026-11-26.2',
      case when n=924 then current_date-interval '10 years' else '1980-01-01'::date end::date);
  end loop;
end $$;
reset role;

-- Canonical products grant credits independently of buyer currency and net cash.
do $$declare seller uuid:='00000000-0000-4000-8000-000000000920';
  buyer uuid:='00000000-0000-4000-8000-000000000921';
  child uuid:='00000000-0000-4000-8000-000000000924';
  draft jsonb:='{"title":"International technique","species":"Esox lucius","access":"shore","day":"2026-01-01","water":null,"technique":"Retrieve along the current.","price":100,"limit":null}';
  receipt jsonb:=jsonb_build_object('holder',buyer,'sku','credits_100','mode','test',
    'order','GPA.INTERNATIONAL.CREDITS','hash',repeat('6',64));
  wallet jsonb; failure_message text;
begin
  perform pg_temp.as_user(920);
  for n in 1..3 loop
    perform public.angler_commerce('publish',jsonb_build_object('offer_id',md5('international tip '||n)::uuid,
      'expected_revision',0,'draft',draft));
  end loop;
  perform public.angler_play_receipt('credit',receipt);
  perform public.angler_play_receipt('credit',receipt);
  perform pg_temp.check_that((select count(*) from angler_commerce.lots where order_ref='GPA.INTERNATIONAL.CREDITS')=1,
    'Canonical receipt replay duplicated credit');
  begin
    perform public.angler_play_receipt('credit',receipt||'{"sku":"credits_100_czk"}');
    raise exception 'SKU alias replaced the verified product';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Receipt mismatch','Wrong product mismatch failure');
  end;
  begin
    perform public.angler_play_receipt('credit',receipt||jsonb_build_object('holder',child,
      'hash',repeat('8',64),'order','GPA.CHILD.REJECTED'));
    raise exception 'Child received purchased credits';
  exception when insufficient_privilege then null; end;
  perform pg_temp.as_user(921);
  wallet:=public.angler_commerce('buy',jsonb_build_object('offer',md5('international tip 1')::uuid,
    'revision',1,'price',100,'paid',90));
  perform pg_temp.check_that(wallet->>'balance'='10','Regional pack changed credit quantity');
  perform pg_temp.as_user(920);
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'pendingCredits'='90' and wallet->>'earned'='0'
    and wallet->>'currency'='CZK' and wallet->>'currencyExponent'='2' and wallet->>'payoutMinimum'='10000',
    'Wallet confused credits, unsettled proceeds or configured currency');
  begin
    perform public.angler_play_receipt('settle',receipt||'{"net":20000}');
    raise exception 'Missing settlement currency accepted';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Settlement currency differs','Missing currency not rejected');
  end;
  begin
    perform public.angler_play_receipt('settle',receipt||'{"net":20000,"currency":"GBP"}');
    raise exception 'Foreign merchant amount added without conversion';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Settlement currency differs','Currency mismatch not rejected');
  end;
  -- This actual merchant net is above the old 1 CZK per credit ceiling.
  perform public.angler_play_receipt('settle',receipt||'{"net":20000,"currency":"CZK"}');
  perform public.angler_play_receipt('settle',receipt||'{"net":20000,"currency":"CZK"}');
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'earned'='15300' and wallet->>'pendingCredits'='0'
    and wallet#>>'{recipient,status}'='missing','Actual settled net or missing recipient incorrect');
  perform pg_temp.check_that((select sum(author_halers+nature_halers+platform_halers)
    from angler_commerce.distribution where author=seller)=18000,'Net split lost minor units');
  begin perform public.angler_commerce('payout'); raise exception 'Missing recipient reserved funds';
    exception when sqlstate 'PT422' then null; end;
  perform pg_temp.check_that(not exists(select from angler_commerce.payouts where author=seller),
    'Missing recipient left a reservation');
  begin update angler_commerce.settings set settlement_currency='GBP';
    raise exception 'Activated ledger currency changed';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Financial settings are fixed after activation','Currency lock failed');
  end;
  begin update angler_commerce.settings set mode='live'; raise exception 'Test ledger switched live';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Use a separate financial environment','Environment lock failed');
  end;
end $$;

-- Clients can request review but cannot self-verify or expose provider references.
set local role authenticated;
select pg_temp.as_user(920);
do $$declare first jsonb; repeated jsonb; begin
  first:=public.angler_commerce('payout_profile','{"country":"GB","reference":"FORGED","status":"verified"}');
  repeated:=public.angler_commerce('payout_profile','{"country":"GB"}');
  perform pg_temp.check_that(first#>>'{recipient,status}'='pending'
    and first#>>'{recipient,requestId}'=repeated#>>'{recipient,requestId}'
    and position('FORGED' in first::text)=0,'Recipient retry or verification boundary failed');
  begin perform public.angler_commerce('payout'); raise exception 'Pending recipient reserved funds';
    exception when sqlstate 'PT422' then null; end;
  begin perform angler_commerce.payout_admin('profiles'); raise exception 'Client listed recipient queue';
    exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Manual provider verification is bound to the exact current request, with TEST references.
do $$declare request uuid; wallet jsonb; failure_message text; begin
  select request_id into request from angler_commerce.payout_profiles where author=auth.uid();
  perform pg_temp.check_that(exists(select from jsonb_array_elements(angler_commerce.payout_admin('profiles')->'items') item
    where item->>'requestId'=request::text),'Pending recipient missing from operator queue');
  begin
    perform angler_commerce.payout_admin('verify_recipient',jsonb_build_object('requestId',request,
      'reference','real-bank-destination','label','UK account ending 0192'));
    raise exception 'Test recipient accepted a real bank destination';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Verified destination and masked label required for this environment',
      'Test recipient marker not enforced');
  end;
  wallet:=angler_commerce.payout_admin('verify_recipient',jsonb_build_object('requestId',request,
    'reference','TEST:provider:0192','label','UK account ending 0192'));
  perform angler_commerce.payout_admin('verify_recipient',jsonb_build_object('requestId',request,
    'reference','TEST:provider:0192','label','UK account ending 0192'));
  perform pg_temp.check_that(wallet#>>'{recipient,status}'='verified'
    and wallet#>>'{recipient,destinationLabel}'='UK account ending 0192'
    and position('TEST:provider' in wallet::text)=0,'Recipient private reference leaked');
end $$;

-- Reservation retries are idempotent; cancellation requires the owner and an unexported instruction.
set local role authenticated;
do $$declare wallet jsonb; target uuid; begin
  wallet:=public.angler_commerce('payout');
  target:=(wallet#>>'{payoutHistory,0,id}')::uuid;
  perform pg_temp.check_that(wallet->>'requested'='15300' and wallet->>'earned'='0','Payout was not reserved');
  perform public.angler_commerce('payout');
  begin perform public.angler_commerce('payout_profile','{"country":"GB","replace":true}');
    raise exception 'Active payout recipient changed'; exception when sqlstate 'PT409' then null; end;
  perform pg_temp.as_user(922);
  begin perform public.angler_commerce('cancel_payout',jsonb_build_object('payout',target));
    raise exception 'Another account cancelled a payout'; exception when sqlstate 'PT404' then null; end;
  perform pg_temp.check_that(jsonb_array_length(public.angler_commerce('status')->'payoutHistory')=0,
    'Payout history leaked between accounts');
  perform pg_temp.as_user(920);
  wallet:=public.angler_commerce('cancel_payout',jsonb_build_object('payout',target));
  perform public.angler_commerce('cancel_payout',jsonb_build_object('payout',target));
  perform pg_temp.check_that(wallet->>'requested'='0' and wallet->>'earned'='15300'
    and wallet#>>'{payoutHistory,0,status}'='cancelled','Cancelled reservation did not release earnings');
  perform public.angler_commerce('payout');
end $$;
reset role;

-- Failed bank instructions release the reservation only after explicit nonpayment confirmation.
do $$declare target uuid; replacement uuid; wallet jsonb; exported jsonb; retry jsonb; failure_message text;
  closed_month date:=(date_trunc('month',now())-interval '1 month')::date;
begin
  select id into target from angler_commerce.payouts where author=auth.uid() and status='requested';
  update angler_commerce.settings set mode='off';
  perform angler_commerce.payout_admin('reject',jsonb_build_object('payout',target,'reason','operator_rejected','rehearsal',true));
  update angler_commerce.settings set mode='test';
  wallet:=public.angler_commerce('payout');
  select id into replacement from angler_commerce.payouts where author=auth.uid() and status='requested';
  perform pg_temp.check_that(replacement<>target,'Retry reused a terminated payout instruction');
  target:=replacement;
  update angler_commerce.payouts set requested_at=closed_month+interval '1 day' where id=target;
  begin perform angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month));
    raise exception 'Test ledger produced normal bank instructions';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Bank operations require a live ledger','Test export gate failed');
  end;
  update angler_commerce.settings set void_checked_at=now()-interval '3 days';
  begin perform angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
    raise exception 'Stale refund watermark permitted export';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Update the Google refund watermark before exporting payouts','Refund watermark gate failed');
  end;
  update angler_commerce.settings set void_checked_at=now();
  exported:=angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
  retry:=angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
  perform pg_temp.check_that(exported=retry and exported->>'rehearsal'='true' and exported->>'environment'='test'
    and exported#>>'{items,0,id}'=target::text and exported#>>'{items,0,destination}'='TEST:provider:0192',
    'Re-export changed instruction identity or rehearsal metadata');
  begin perform public.angler_commerce('cancel_payout',jsonb_build_object('payout',target));
    raise exception 'Exported instruction cancelled by author'; exception when sqlstate 'PT409' then null; end;
  begin perform angler_commerce.payout_admin('fail',jsonb_build_object('payout',target,'reason','transfer_failed','rehearsal',true));
    raise exception 'Unconfirmed transfer failure released funds';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Confirm the provider did not transfer money before releasing funds',
      'Nonpayment confirmation not required');
  end;
  update angler_commerce.settings set mode='off';
  begin perform angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
    raise exception 'Paused storefront exported new bank instructions';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Financial environment is inactive','Pause export gate failed');
  end;
  wallet:=angler_commerce.payout_admin('fail',jsonb_build_object('payout',target,'reason','transfer_failed',
    'confirmedUnpaid',true,'rehearsal',true));
  perform pg_temp.check_that(wallet->>'earned'='15300' and wallet->>'requested'='0','Failed payout retained reservation');
  update angler_commerce.settings set mode='test';
  perform public.angler_commerce('payout');
  select id into replacement from angler_commerce.payouts where author=auth.uid() and status='requested';
  perform pg_temp.check_that(replacement<>target,'Failed transfer retry reused bank instruction ID');
  update angler_commerce.payouts set requested_at=closed_month+interval '2 days' where id=replacement;
  exported:=angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
  perform pg_temp.check_that(jsonb_array_length(exported->'items')=1 and exported#>>'{items,0,id}'=replacement::text,
    'Failed instruction was exported again');
  update angler_commerce.settings set mode='off';
  begin perform angler_commerce.payout_admin('paid',jsonb_build_object('payout',replacement,'reference','TEST:bank:receipt'));
    raise exception 'Paused test payment confirmed without rehearsal';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Bank operations require a live ledger','Paused test confirmation gate failed');
  end;
  wallet:=angler_commerce.payout_admin('paid',jsonb_build_object('payout',replacement,'reference','TEST:bank:receipt','rehearsal',true));
  perform angler_commerce.payout_admin('paid',jsonb_build_object('payout',replacement,'reference','TEST:bank:receipt','rehearsal',true));
  perform pg_temp.check_that(wallet->>'paid'='15300' and wallet->>'requested'='0' and wallet->>'priorPayout'='true',
    'Confirmed payout missing from wallet');
  begin perform angler_commerce.payout_admin('paid',jsonb_build_object('payout',replacement,'reference','TEST:different','rehearsal',true));
    raise exception 'Payout confirmed with conflicting bank references';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Payout is not an exported instruction','Conflicting confirmation not rejected');
  end;
  perform pg_temp.check_that(exists(select from jsonb_array_elements(angler_commerce.payout_admin('payouts','{"status":"paid"}')->'items') item
    where item->>'id'=replacement::text),'Operator history lost confirmed payout');
  -- A late refund reverses sale allocations, preserves history and creates carry.
  perform public.angler_play_receipt('void',jsonb_build_object('hash',repeat('6',64)));
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'earned'='-15300' and wallet->>'paid'='15300'
    and jsonb_array_length(wallet->'payoutHistory')=4,'Late refund erased payout history or negative carry');
  update angler_commerce.settings set mode='test';
end $$;

-- Reverification uses a new request identity; stale approvals cannot replace it.
do $$declare old_request uuid; current_request uuid; wallet jsonb; failure_message text; begin
  select request_id into old_request from angler_commerce.payout_profiles where author=auth.uid();
  wallet:=angler_commerce.payout_admin('suspend_recipient',jsonb_build_object('author',auth.uid(),'reason','recipient_unavailable'));
  perform pg_temp.check_that(wallet#>>'{recipient,status}'='suspended','Recipient suspension not visible');
  wallet:=public.angler_commerce('payout_profile','{"country":"GB"}');
  current_request:=(wallet#>>'{recipient,requestId}')::uuid;
  perform pg_temp.check_that(current_request<>old_request,'Reverification reused an old request');
  begin perform angler_commerce.payout_admin('verify_recipient',jsonb_build_object('requestId',old_request,
    'reference','TEST:stale','label','Old destination')); raise exception 'Stale recipient approval accepted';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Recipient request unavailable','Stale request not rejected');
  end;
  wallet:=angler_commerce.payout_admin('reject_recipient',jsonb_build_object('requestId',current_request,'reason','details_mismatch'));
  perform pg_temp.check_that(wallet#>>'{recipient,status}'='rejected'
    and wallet#>>'{recipient,reason}'='details_mismatch','Recipient review failure unavailable to author');
  wallet:=public.angler_commerce('payout_profile','{"country":"GB"}');
  current_request:=(wallet#>>'{recipient,requestId}')::uuid;
  perform angler_commerce.payout_admin('verify_recipient',jsonb_build_object('requestId',current_request,
    'reference','TEST:provider:new','label','UK account ending 9012'));
end $$;

-- Refunds before export terminate the uncovered request instead of deleting history.
do $$declare receipt jsonb; target uuid; wallet jsonb;
  closed_month date:=(date_trunc('month',now())-interval '1 month')::date;
begin
  perform pg_temp.as_user(923);
  receipt:=jsonb_build_object('holder',auth.uid(),'sku','credits_100','mode','test',
    'order','GPA.INTERNATIONAL.REFUND','hash',repeat('9',64));
  perform public.angler_play_receipt('credit',receipt);
  perform public.angler_play_receipt('settle',receipt||'{"net":50000,"currency":"CZK"}');
  perform public.angler_commerce('buy',jsonb_build_object('offer',md5('international tip 2')::uuid,
    'revision',1,'price',100,'paid',90));
  perform pg_temp.as_user(920);
  perform public.angler_commerce('payout');
  select id into target from angler_commerce.payouts where author=auth.uid() and status='requested';
  update angler_commerce.payouts set requested_at=closed_month+interval '3 days' where id=target;
  perform public.angler_play_receipt('void',receipt);
  perform angler_commerce.payout_admin('export',jsonb_build_object('month',closed_month,'rehearsal',true));
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'requested'='0' and wallet->>'earned'='-15300'
    and exists(select from angler_commerce.payouts where id=target and status='rejected' and reason='balance_changed'),
    'Uncovered payout was exported, erased or kept reserved');
  perform pg_temp.check_that(position('TEST:provider' in wallet::text)=0 and position('TEST:bank' in wallet::text)=0,
    'Private payout references reached the client');
end $$;

-- Refund delivery can precede the original month's earnings report. Reconcile
-- that historical basis without resurrecting credits or blocking other orders.
do $$declare refunded jsonb; unrelated jsonb; unknown jsonb; wallet jsonb; failure_message text;
  buyer uuid:='00000000-0000-4000-8000-000000000921';
  seller_actor uuid:='00000000-0000-4000-8000-000000000922';
  offer uuid:=md5('refund before statement offer')::uuid;
begin
  perform pg_temp.as_user(922);
  perform public.angler_commerce('publish',jsonb_build_object('offer_id',offer,'expected_revision',0,
    'draft','{"title":"Report timing","species":"Esox lucius","access":"shore","day":"2026-01-01","water":null,"technique":"Work with the current.","price":20,"limit":null}'::jsonb));
  refunded:=jsonb_build_object('holder',buyer,'sku','credits_50','mode','test','order','GPA.REFUND.BEFORE.STATEMENT',
    'hash',encode(sha256('refund before statement'::bytea),'hex'));
  unrelated:=jsonb_build_object('holder',buyer,'sku','credits_50','mode','test','order','GPA.UNRELATED.STATEMENT',
    'hash',encode(sha256('unrelated statement'::bytea),'hex'));
  unknown:=jsonb_build_object('holder',buyer,'sku','credits_50','mode','test','order','GPA.NEVER.GRANTED',
    'hash',encode(sha256('never granted statement'::bytea),'hex'));
  perform public.angler_play_receipt('credit',refunded);
  perform pg_temp.as_user(921);
  perform public.angler_commerce('buy',jsonb_build_object('offer',offer,'revision',1,'price',20,'paid',10));
  perform public.angler_play_receipt('void',refunded);
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'balance'='10','Refund did not remove the purchased pack');
  update angler_commerce.settings set mode='off';
  perform public.angler_play_receipt('credit',unrelated);
  begin perform public.angler_commerce('buy',jsonb_build_object('offer',offer,'revision',1,'price',20,'paid',10));
    raise exception 'Paused storefront allowed a new content purchase';
  exception when sqlstate 'PT503' then null; end;
  perform public.angler_play_receipt('settle',refunded||'{"net":2500,"currency":"CZK"}');
  perform public.angler_play_receipt('settle',unrelated||'{"net":4000,"currency":"CZK"}');
  -- Re-importing the same historical report remains idempotent.
  perform public.angler_play_receipt('settle',refunded||'{"net":2500,"currency":"CZK"}');
  perform public.angler_play_receipt('settle',unrelated||'{"net":4000,"currency":"CZK"}');
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'balance'='60'
    and (select voided and net_halers=2500 and settled_at is not null from angler_commerce.lots
      where order_ref='GPA.REFUND.BEFORE.STATEMENT')
    and (select not voided and net_halers=4000 from angler_commerce.lots where order_ref='GPA.UNRELATED.STATEMENT'),
    'Historical reconciliation restored a refunded pack or blocked another order');
  begin perform public.angler_play_receipt('credit',refunded); raise exception 'Refunded pack credited again';
    exception when sqlstate 'PT410' then null; end;
  begin perform public.angler_play_receipt('settle',refunded||'{"net":2501,"currency":"CZK"}');
    raise exception 'Refunded historical basis changed';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Settlement differs','Changed historical basis not rejected');
  end;
  begin perform public.angler_play_receipt('settle',refunded||'{"net":2500,"currency":"GBP"}');
    raise exception 'Refunded historical currency changed';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Settlement currency differs','Changed historical currency not rejected');
  end;
  perform public.angler_play_receipt('void',unknown);
  begin perform public.angler_play_receipt('settle',unknown||'{"net":2500,"currency":"CZK"}');
    raise exception 'Never-verified purchase obtained a settlement';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Unknown order','Unknown refunded lot was settled');
  end;
  perform pg_temp.as_user(922);
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'earned'='0' and wallet->>'pendingCredits'='0'
    and not exists(select from angler_commerce.distribution where author=seller_actor),
    'Reconciled refund generated author proceeds');
end $$;
update angler_commerce.settings set mode='off';
select pg_temp.check_that(public.angler_commerce('status')->>'currency'='CZK',
  'Disabled store lost currency metadata and history');

-- A clean installation may choose a different merchant currency and minimum.
-- This transaction-local reset creates a separate empty financial test environment.
savepoint sterling_ledger;
truncate angler_commerce.settings,angler_commerce.lots,angler_commerce.allocations,
  angler_commerce.sales,angler_commerce.offers,angler_commerce.payouts,
  angler_commerce.recipients,angler_commerce.payout_profiles,angler_commerce.voids,
  angler_commerce.nature_transfers restart identity;
insert into angler_commerce.settings(settlement_currency,payout_minimum_minor) values('GBP',1000);
do $$declare failure_message text; begin
  begin perform public.angler_play_receipt('credit',jsonb_build_object(
    'holder','00000000-0000-4000-8000-000000000921','sku','credits_50','mode','test',
    'order','GPA.UNACTIVATED','hash',repeat('4',64)));
    raise exception 'Pristine inactive environment accepted a purchase';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Incorrect payment environment','Pristine credit gate failed');
  end;
end $$;
update angler_commerce.settings set mode='test';
do $$declare receipt jsonb; wallet jsonb; failure_message text; begin
  perform pg_temp.as_user(921);
  receipt:=jsonb_build_object('holder',auth.uid(),'sku','credits_50','mode','test',
    'order','GPA.STERLING.MERCHANT','hash',repeat('5',64));
  perform public.angler_play_receipt('credit',receipt);
  perform public.angler_play_receipt('settle',receipt||'{"net":187,"currency":"GBP"}');
  wallet:=public.angler_commerce('status');
  perform pg_temp.check_that(wallet->>'balance'='50' and wallet->>'currency'='GBP'
    and wallet->>'currencyExponent'='2' and wallet->>'payoutMinimum'='1000',
    'GBP installation retained CZK values or a nominal credit price');
  begin perform public.angler_play_receipt('settle',receipt||'{"net":187,"currency":"CZK"}');
    raise exception 'CZK amount settled into GBP installation';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Settlement currency differs','GBP settlement currency guard failed');
  end;
  begin update angler_commerce.settings set payout_minimum_minor=1;
    raise exception 'Active payout minimum changed';
  exception when raise_exception then
    get stacked diagnostics failure_message=MESSAGE_TEXT;
    perform pg_temp.check_that(failure_message='Financial settings are fixed after activation','Payout minimum lock failed');
  end;
end $$;
rollback to sterling_ledger;
