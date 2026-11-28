-- Credits are a content unit. Reconciled money is expressed separately in the
-- merchant's configured settlement currency; it is never inferred from credits.
lock table angler_commerce.settings, angler_commerce.lots,
  angler_commerce.payouts, angler_commerce.recipients in share row exclusive mode;
alter table angler_commerce.settings
  add column settlement_currency text not null default 'CZK'
    check (settlement_currency in ('CZK','EUR','GBP','USD')),
  add column currency_exponent integer not null default 2 check (currency_exponent=2),
  add column payout_minimum_minor bigint not null default 10000
    check (payout_minimum_minor between 1 and 9007199254740991);

-- Keep the established column names for installed clients and operator tools.
comment on column angler_commerce.lots.net_halers is
  'Actual net merchant proceeds in settings.settlement_currency minor units; historical name only.';
comment on column angler_commerce.payouts.halers is
  'Reserved merchant settlement minor units, not credit units or buyer currency.';
do $$declare item record; begin
  for item in select conname from pg_constraint
    where conrelid='angler_commerce.lots'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%net_halers%'
      and pg_get_constraintdef(oid) like '%units%'
  loop execute format('alter table angler_commerce.lots drop constraint %I',item.conname); end loop;
end $$;
alter table angler_commerce.lots add constraint actual_net_is_nonnegative check (net_halers>=0);
alter table angler_commerce.lots add column product_id text;
update angler_commerce.lots set product_id='credits_'||units||'_czk' where source='google';
alter table angler_commerce.lots add constraint receipt_has_known_product check (
  (source='welcome' and product_id is null) or
  (source='google' and product_id is not null and
    ((units=50 and product_id in ('credits_50','credits_50_czk')) or
     (units=100 and product_id in ('credits_100','credits_100_czk')))));

-- Freeze both the financial environment and its monetary interpretation.
create or replace function angler_commerce.keep_environment() returns trigger
language plpgsql set search_path='' as $$
begin
  new.environment:=coalesce(old.environment,nullif(new.mode,'off'));
  if new.mode<>'off' and new.environment<>new.mode then
    raise exception 'Use a separate financial environment';
  end if;
  if old.environment is not null and
    (new.settlement_currency,new.currency_exponent,new.payout_minimum_minor) is distinct from
    (old.settlement_currency,old.currency_exponent,old.payout_minimum_minor) then
    raise exception 'Financial settings are fixed after activation';
  end if;
  return new;
end $$;

-- Provider references remain private. The app requests verification and receives
-- only its status and a provider-supplied masked description after verification.
create table angler_commerce.payout_profiles (
  author uuid primary key references angler_private.profiles(user_id) on delete cascade,
  request_id uuid not null unique default gen_random_uuid(),
  country text check(country ~ '^[A-Z]{2}$'),
  status text not null default 'pending' check(status in ('pending','verified','rejected','suspended')),
  destination_label text check(length(destination_label) between 1 and 120),
  reason text check(reason in ('verification_required','details_mismatch','unsupported_destination','recipient_unavailable')),
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  verified_at timestamptz,
  check(status<>'verified' or (verified_at is not null and destination_label is not null))
);
create index payout_profile_queue on angler_commerce.payout_profiles(status,requested_at);
alter table angler_commerce.payout_profiles enable row level security;
revoke all on angler_commerce.payout_profiles from public,anon,authenticated;
insert into angler_commerce.payout_profiles(author,status,destination_label,requested_at,updated_at,verified_at)
  select r.author,'verified','Verified destination',r.checked_at,r.checked_at,r.checked_at
  from angler_commerce.recipients r join angler_private.profiles p on p.user_id=r.author;
update angler_commerce.payout_profiles p set status='suspended',reason='verification_required'
  from angler_commerce.recipients r,angler_commerce.settings s
  where p.author=r.author and
    ((s.environment='test' and r.provider_reference not like 'TEST:%') or
     (s.environment='live' and r.provider_reference like 'TEST:%'));

alter table angler_commerce.payouts
  add column status text not null default 'requested'
    check(status in ('requested','exported','paid','cancelled','rejected','failed')),
  add column currency text not null default 'CZK' check(currency in ('CZK','EUR','GBP','USD')),
  add column recipient_request_id uuid,
  add column updated_at timestamptz not null default now(),
  add column reason text check(reason in ('cancelled_by_author','recipient_required','recipient_changed',
    'balance_changed','operator_rejected','transfer_failed','destination_rejected'));
update angler_commerce.payouts p set
  status=case when paid_at is not null then 'paid' when exported_month is not null then 'exported' else 'requested' end,
  updated_at=coalesce(paid_at,requested_at),currency=s.settlement_currency
  from angler_commerce.settings s;
update angler_commerce.payouts p set recipient_request_id=r.request_id,
  destination=coalesce(p.destination,d.provider_reference)
  from angler_commerce.payout_profiles r join angler_commerce.recipients d using(author)
  where p.author=r.author and r.status='verified';
-- A pre-existing unexported reservation without a verified payee is recoverable.
-- Exported instructions may already have been sent; an operator must resolve them.
update angler_commerce.payouts set status='rejected',reason='recipient_required',updated_at=now()
  where status='requested' and recipient_request_id is null;
drop index angler_commerce.unresolved_payout;
create unique index unresolved_payout on angler_commerce.payouts(author)
  where status in ('requested','exported');
create index author_payout_history on angler_commerce.payouts(author,requested_at desc,id);
create index pending_payout_export on angler_commerce.payouts(requested_at,author)
  where status='requested';
alter table angler_commerce.payouts drop constraint payouts_halers_check;
alter table angler_commerce.payouts add constraint payout_amount_is_safe
  check(halers between 1 and 9007199254740991);
alter table angler_commerce.payouts add constraint payout_state_matches_confirmation check(
  (status='paid')=(paid_at is not null) and
  (status<>'paid' or (bank_reference is not null and exported_month is not null)) and
  (status<>'exported' or (exported_month is not null and destination is not null)));

-- Present balances and audit history without returning provider account references.
create or replace function angler_commerce.wallet(actor uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'mode',s.mode,'currency',s.settlement_currency,'currencyExponent',s.currency_exponent,
    'payoutMinimum',s.payout_minimum_minor,
    'balance',coalesce((select sum(available) from angler_commerce.remaining where holder=actor),0),
    'welcomeBalance',coalesce((select sum(available) from angler_commerce.remaining where holder=actor and source='welcome'),0),
    'earned',coalesce((select sum(author_halers) from angler_commerce.distribution where author=actor),0)
      -coalesce((select sum(halers) from angler_commerce.payouts where author=actor and status in ('requested','exported','paid')),0),
    'pendingCredits',coalesce((select sum(units) from angler_commerce.distribution where author=actor and settled_at is null),0),
    'requested',coalesce((select sum(halers) from angler_commerce.payouts where author=actor and status in ('requested','exported')),0),
    'paid',coalesce((select sum(halers) from angler_commerce.payouts where author=actor and status='paid'),0),
    'published',(select count(*) from angler_commerce.offers c join angler_market.offers o on c.offer=o.id where o.seller=actor and not o.withdrawn),
    'priorPayout',exists(select from angler_commerce.payouts where author=actor and status='paid'),
    'recipient',coalesce((select jsonb_build_object('status',p.status,'requestId',p.request_id,
      'country',p.country,'destinationLabel',p.destination_label,'reason',p.reason,
      'requestedAt',p.requested_at,'verifiedAt',p.verified_at)
      from angler_commerce.payout_profiles p where p.author=actor),'{"status":"missing"}'::jsonb),
    'payoutHistory',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'status',p.status,
      'amount',p.halers,'currency',p.currency,'requestedAt',p.requested_at,'updatedAt',p.updated_at,
      'paidAt',p.paid_at,'reason',p.reason) order by p.requested_at desc,p.id)
      from (select * from angler_commerce.payouts where author=actor order by requested_at desc,id limit 20) p),'[]'::jsonb)
  ) from angler_commerce.settings s
$$;

-- Create or replace a verification request, preserving idempotency for retries.
create function angler_commerce.request_payout_profile(actor uuid,args jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare target_country text:=upper(btrim(args->>'country')); profile angler_commerce.payout_profiles;
begin
  if target_country is null or target_country !~ '^[A-Z]{2}$' then
    raise exception 'Choose a payout country' using errcode='PT422';
  end if;
  select * into profile from angler_commerce.payout_profiles where author=actor;
  if profile.status in ('pending','verified') and profile.country=target_country
     and coalesce(args->'replace','false'::jsonb)<>'true'::jsonb then
    return angler_commerce.wallet(actor);
  end if;
  if exists(select from angler_commerce.payouts where author=actor and status in ('requested','exported')) then
    raise exception 'Resolve the active payout before changing its recipient' using errcode='PT409';
  end if;
  insert into angler_commerce.payout_profiles(author,country) values(actor,target_country)
    on conflict(author) do update set request_id=gen_random_uuid(),country=excluded.country,
      status='pending',destination_label=null,reason=null,requested_at=now(),updated_at=now(),verified_at=null;
  delete from angler_commerce.recipients where author=actor;
  return angler_commerce.wallet(actor);
end $$;

-- Reserve only settled proceeds after the destination and eligibility are verified.
create or replace function angler_commerce.request_payout(actor uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare wallet jsonb; profile angler_commerce.payout_profiles; reference text;
begin
  wallet:=angler_commerce.wallet(actor);
  if (wallet->>'requested')::numeric>0 then return wallet; end if;
  select * into profile from angler_commerce.payout_profiles where author=actor and status='verified';
  select provider_reference into reference from angler_commerce.recipients where author=actor;
  if profile.author is null or reference is null then raise exception 'Verified payout recipient required' using errcode='PT422'; end if;
  if (wallet->>'earned')::numeric<(wallet->>'payoutMinimum')::bigint
    or (not (wallet->>'priorPayout')::boolean and (wallet->>'published')::integer<3) then
    raise exception 'Payout threshold not met' using errcode='PT422';
  end if;
  insert into angler_commerce.payouts(author,halers,currency,recipient_request_id,destination)
    values(actor,(wallet->>'earned')::bigint,wallet->>'currency',profile.request_id,reference);
  return angler_commerce.wallet(actor);
end $$;

-- An author may release an instruction only before it has been exported.
create function angler_commerce.cancel_payout(actor uuid,target uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare payment angler_commerce.payouts;
begin
  select * into payment from angler_commerce.payouts where id=target and author=actor for update;
  if not found then raise exception 'Payout unavailable' using errcode='PT404'; end if;
  if payment.status='cancelled' then return angler_commerce.wallet(actor); end if;
  if payment.status<>'requested' then raise exception 'Payout already processing' using errcode='PT409'; end if;
  update angler_commerce.payouts set status='cancelled',reason='cancelled_by_author',updated_at=now() where id=target;
  return angler_commerce.wallet(actor);
end $$;

-- Dispatch actor-bound requests behind the existing verified-age and wallet locks.
create or replace function angler_commerce.market(op text,args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject(); cfg angler_commerce.settings;
  target uuid:=(args->>'offer')::uuid; o angler_market.offers;
begin
  select * into strict cfg from angler_commerce.settings;
  if op='status' then return angler_commerce.wallet(actor)||jsonb_build_object('enrolled',
    exists(select from angler_commerce.offers where offer=target)); end if;
  if op='discover' then return angler_commerce.discover(args->>'water',(args->>'cursor')::bigint,true); end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,37));
  -- A disabled storefront must not trap an unexported reservation.
  if op='cancel_payout' then return angler_commerce.cancel_payout(actor,(args->>'payout')::uuid); end if;
  if cfg.mode='off' then raise exception 'Store unavailable' using errcode='PT503'; end if;
  if op='payout_profile' then return angler_commerce.request_payout_profile(actor,args); end if;
  if op='payout' then return angler_commerce.request_payout(actor); end if;
  if op='publish' then return angler_commerce.publish_offer(args); end if;
  select * into o from angler_market.offers where id=target for update;
  if not found then raise exception 'Offer unavailable' using errcode='PT404'; end if;
  case op
    when 'enroll' then return angler_commerce.enroll_offer(actor,o,args);
    when 'buy' then return angler_commerce.purchase_offer(actor,o,args);
    else raise exception 'Ineligible purchase' using errcode='42501';
  end case;
end $$;

-- Map verified products to immutable credit quantities, irrespective of local price.
create or replace function angler_commerce.credit_receipt(actor uuid,h text,fund angler_commerce.lots,args jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare qty integer; financial_environment text;
begin
  select environment into financial_environment from angler_commerce.settings;
  -- Pausing new sales must not lose a genuine already-paid purchase or its acknowledgement.
  if financial_environment is null or financial_environment is distinct from args->>'mode'
    or args->>'mode' not in ('live','test') or nullif(args->>'order','') is null then
    raise exception 'Incorrect payment environment';
  end if;
  qty:=case args->>'sku' when 'credits_50' then 50 when 'credits_50_czk' then 50
    when 'credits_100' then 100 when 'credits_100_czk' then 100 end;
  if qty is null or actor is null or not exists(select from angler_private.profiles where user_id=actor) then
    raise exception 'Invalid purchase';
  end if;
  if fund.id is null and not exists(select from angler_private.profiles
    where user_id=actor and angler_private.age_years(born_on)>=15) then
    raise exception 'Purchase unavailable for this account' using errcode='42501';
  end if;
  if fund.id is null then
    insert into angler_commerce.lots(holder,source,units,token_hash,order_ref,product_id)
      values(actor,'google',qty,h,args->>'order',args->>'sku');
  elsif fund.holder is distinct from (args->>'holder')::uuid or fund.units<>qty
    or fund.order_ref is distinct from args->>'order' or fund.product_id is distinct from args->>'sku' then
    raise exception 'Receipt mismatch';
  end if;
end $$;

-- Only an explicit, matching merchant currency may establish a pack's net basis.
create or replace function angler_commerce.settle_receipt(fund angler_commerce.lots,args jsonb) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if fund.id is null or args->>'order' is distinct from fund.order_ref or args->>'net' is null then
    raise exception 'Unknown order';
  end if;
  if args->>'currency' is distinct from (select settlement_currency from angler_commerce.settings) then
    raise exception 'Settlement currency differs';
  end if;
  if fund.net_halers is not null and fund.net_halers<>(args->>'net')::integer then
    raise exception 'Settlement differs';
  end if;
  update angler_commerce.lots set net_halers=(args->>'net')::integer,settled_at=coalesce(settled_at,now()) where id=fund.id;
end $$;

-- Serialize refund reductions with payout export and conservation confirmation.
-- Author locks are taken before any offers, preserving purchase lock order.
create or replace function angler_commerce.receipt(op text,args jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare h text:=args->>'hash'; actor uuid; fund angler_commerce.lots; affected uuid;
begin
  if op='holder' then return jsonb_build_object('holder',
    (select holder from angler_commerce.holders where binding=args->>'binding')); end if;
  if h is null or h !~ '^[a-f0-9]{64}$' then raise exception 'Invalid receipt'; end if;
  if op in ('settle','void') then perform pg_advisory_xact_lock(37912017); end if;
  perform pg_advisory_xact_lock(hashtextextended(h,41));
  select * into fund from angler_commerce.lots where token_hash=h;
  actor:=coalesce(fund.holder,(args->>'holder')::uuid);
  if actor is not null then perform pg_advisory_xact_lock(hashtextextended(actor::text,37)); end if;
  if op='void' then
    for affected in select distinct s.author from angler_commerce.sales s
      join angler_commerce.allocations a on a.sale=s.id where a.lot=fund.id and not s.voided order by s.author
    loop perform pg_advisory_xact_lock(hashtextextended(affected::text,37)); end loop;
    perform angler_commerce.void_receipt(h,fund);
  else
    -- The original monthly statement can arrive after a refund notification.
    -- Preserve its validated historical basis without restoring the voided lot.
    if op<>'settle' and exists(select from angler_commerce.voids where token_hash=h) then
      raise exception 'Receipt voided' using errcode='PT410'; end if;
    case op
      when 'settle' then perform angler_commerce.settle_receipt(fund,args);
      when 'credit' then perform angler_commerce.credit_receipt(actor,h,fund,args);
      else raise exception 'Unknown receipt action';
    end case;
  end if;
  return '{}'::jsonb;
end $$;

-- Operator-only queue, verification and settlement transitions. Rehearsals can
-- touch only the isolated test ledger and references explicitly marked TEST:.
create function angler_commerce.payout_admin(op text,args jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare cfg angler_commerce.settings; actor uuid; profile angler_commerce.payout_profiles;
  payment angler_commerce.payouts; target uuid; month_start date; reason_code text:=args->>'reason';
  reference text:=nullif(btrim(args->>'reference'),''); label text:=nullif(btrim(args->>'label'),'');
  rehearsal boolean:=coalesce(args->'rehearsal'='true'::jsonb,false); result jsonb; item record;
begin
  select * into strict cfg from angler_commerce.settings;
  if op='profiles' then
    if coalesce(args->>'status','pending') not in ('pending','verified','rejected','suspended') then
      raise exception 'Unknown recipient status'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('requestId',p.request_id,'author',p.author,'country',p.country,
      'status',p.status,'requestedAt',p.requested_at,'updatedAt',p.updated_at,'reason',p.reason)
      order by p.requested_at,p.author),'[]'::jsonb) into result
      from (select * from angler_commerce.payout_profiles where status=coalesce(args->>'status','pending')
        order by requested_at,author limit 100) p;
  elsif op='payouts' then
    if args ? 'status' and args->>'status' not in ('requested','exported','paid','cancelled','rejected','failed') then
      raise exception 'Unknown payout status'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'author',p.author,'status',p.status,'amount',p.halers,
      'currency',p.currency,'requestedAt',p.requested_at,'updatedAt',p.updated_at,'paidAt',p.paid_at,'reason',p.reason)
      order by p.requested_at desc,p.id),'[]'::jsonb) into result
      from (select * from angler_commerce.payouts where not (args ? 'status') or status=args->>'status'
        order by requested_at desc,id limit 100) p;
  else
    if cfg.environment is null or (cfg.mode<>'off' and cfg.environment is distinct from cfg.mode)
      or (cfg.mode='off' and op not in ('paid','fail','reject')) then
      raise exception 'Financial environment is inactive'; end if;
    if rehearsal and cfg.environment<>'test' then raise exception 'Rehearsal requires an isolated test ledger'; end if;
    if op in ('export','paid','fail','reject') then
      if cfg.environment='test' and not rehearsal then raise exception 'Bank operations require a live ledger'; end if;
      perform pg_advisory_xact_lock(37912017);
    end if;
    if op in ('verify_recipient','reject_recipient','suspend_recipient') then
      if op='suspend_recipient' then actor:=(args->>'author')::uuid;
      else select p.author into actor from angler_commerce.payout_profiles p where request_id=(args->>'requestId')::uuid; end if;
      if actor is null then raise exception 'Recipient request unavailable'; end if;
      perform pg_advisory_xact_lock(hashtextextended(actor::text,37));
      select * into profile from angler_commerce.payout_profiles where author=actor for update;
      if not found or (op<>'suspend_recipient' and profile.request_id is distinct from (args->>'requestId')::uuid) then
        raise exception 'Recipient request changed'; end if;
      if op='verify_recipient' then
        if reference is null or length(reference)>500 or label is null or length(label)>120
          or (cfg.environment='test') is distinct from (reference like 'TEST:%') then
          raise exception 'Verified destination and masked label required for this environment'; end if;
        if profile.status='verified' then
          if profile.destination_label=label and exists(select from angler_commerce.recipients
            where author=actor and provider_reference=reference) then return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal); end if;
          raise exception 'Recipient already verified differently';
        end if;
        if profile.status<>'pending' then raise exception 'Recipient is not pending verification'; end if;
        insert into angler_commerce.recipients(author,provider_reference,checked_at) values(actor,reference,now())
          on conflict(author) do update set provider_reference=excluded.provider_reference,checked_at=excluded.checked_at;
        update angler_commerce.payout_profiles set status='verified',destination_label=label,reason=null,
          verified_at=now(),updated_at=now() where author=actor;
      else
        if reason_code is null or reason_code not in ('verification_required','details_mismatch','unsupported_destination','recipient_unavailable') then
          raise exception 'Choose a recipient review reason'; end if;
        if op='reject_recipient' and profile.status not in ('pending','rejected') then
          raise exception 'Recipient is not pending verification'; end if;
        update angler_commerce.payout_profiles set status=case when op='reject_recipient' then 'rejected' else 'suspended' end,
          reason=reason_code,updated_at=now() where author=actor;
        update angler_commerce.payouts set status='rejected',reason='recipient_required',updated_at=now()
          where author=actor and status='requested';
      end if;
      return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal);
    elsif op='export' then
      month_start:=(args->>'month')::date;
      if month_start is null or extract(day from month_start)<>1 or month_start>=date_trunc('month',current_date)::date then
        raise exception 'Select a completed month'; end if;
      if cfg.void_checked_at is null or cfg.void_checked_at<now()-interval '2 days' then
        raise exception 'Update the Google refund watermark before exporting payouts'; end if;
      -- Lock actors before payout rows, consistently with the authenticated dispatcher.
      for item in select id,author from angler_commerce.payouts where status='requested'
        and requested_at<month_start+interval '1 month' order by author,id
      loop
        perform pg_advisory_xact_lock(hashtextextended(item.author::text,37));
        select * into payment from angler_commerce.payouts where id=item.id for update;
        if payment.status<>'requested' then continue; end if;
        select * into profile from angler_commerce.payout_profiles where author=payment.author;
        select provider_reference into reference from angler_commerce.recipients where author=payment.author;
        reason_code:=case
          when profile.status is distinct from 'verified' or reference is null then 'recipient_required'
          when profile.request_id is distinct from payment.recipient_request_id or reference is distinct from payment.destination
            or (cfg.environment='test') is distinct from (reference like 'TEST:%') then 'recipient_changed'
          when (angler_commerce.wallet(payment.author)->>'earned')::bigint<0 then 'balance_changed' end;
        if reason_code is not null then
          update angler_commerce.payouts set status='rejected',reason=reason_code,updated_at=now() where id=payment.id;
        else
          update angler_commerce.payouts set status='exported',exported_month=month_start,updated_at=now() where id=payment.id;
        end if;
      end loop;
      if exists(select from angler_commerce.payouts where exported_month=month_start and status in ('exported','paid')
        and (currency<>cfg.settlement_currency or destination is null
          or (cfg.environment='test') is distinct from (destination like 'TEST:%'))) then
        raise exception 'Review historical payout destinations before re-export';
      end if;
      select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'author',p.author,'destination',p.destination,
        'amount',p.halers,'currency',p.currency,'status',p.status,'requestedAt',p.requested_at,'paidAt',p.paid_at)
        order by p.id),'[]'::jsonb) into result from angler_commerce.payouts p
        where exported_month=month_start and status in ('exported','paid');
    elsif op in ('paid','reject','fail') then
      target:=(args->>'payout')::uuid;
      select p.author into actor from angler_commerce.payouts p where id=target;
      if actor is null then raise exception 'Payout unavailable'; end if;
      perform pg_advisory_xact_lock(hashtextextended(actor::text,37));
      select * into payment from angler_commerce.payouts where id=target for update;
      if op='paid' then
        if reference is null or length(reference)>500 or (cfg.environment='test') is distinct from (reference like 'TEST:%') then
          raise exception 'Bank confirmation required for this environment'; end if;
        if payment.status='paid' and payment.bank_reference=reference then return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal); end if;
        if payment.status<>'exported' then raise exception 'Payout is not an exported instruction'; end if;
        update angler_commerce.payouts set status='paid',bank_reference=reference,paid_at=now(),updated_at=now() where id=target;
      elsif op='reject' then
        if reason_code is null or reason_code not in ('recipient_required','recipient_changed','balance_changed','operator_rejected') then
          raise exception 'Choose a payout rejection reason'; end if;
        if payment.status='rejected' and payment.reason=reason_code then return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal); end if;
        if payment.status<>'requested' then raise exception 'Only an unexported payout may be rejected'; end if;
        update angler_commerce.payouts set status='rejected',reason=reason_code,updated_at=now() where id=target;
      else
        if args->'confirmedUnpaid' is distinct from 'true'::jsonb then
          raise exception 'Confirm the provider did not transfer money before releasing funds'; end if;
        if reason_code is null or reason_code not in ('transfer_failed','destination_rejected') then
          raise exception 'Choose a transfer failure reason'; end if;
        if payment.status='failed' and payment.reason=reason_code then return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal); end if;
        if payment.status<>'exported' then raise exception 'Only an exported payout may be marked failed'; end if;
        update angler_commerce.payouts set status='failed',reason=reason_code,updated_at=now() where id=target;
      end if;
      return angler_commerce.wallet(actor)||jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal);
    else raise exception 'Unknown payout operation'; end if;
  end if;
  return jsonb_build_object('environment',cfg.environment,'rehearsal',rehearsal,'currency',cfg.settlement_currency,
    'currencyExponent',cfg.currency_exponent,'items',result);
end $$;

revoke all on function angler_commerce.request_payout_profile(uuid,jsonb),
  angler_commerce.cancel_payout(uuid,uuid),angler_commerce.payout_admin(text,jsonb)
  from public,anon,authenticated;
