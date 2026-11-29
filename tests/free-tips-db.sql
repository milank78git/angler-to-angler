\ir ../supabase/migrations/20261129070000_free_community_tips.sql

create or replace function pg_temp.check_that(ok boolean, detail text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%',detail; end if; end $$;

do $$
declare
  author uuid := gen_random_uuid(); reader uuid := gen_random_uuid(); child uuid := gen_random_uuid();
  tip uuid := gen_random_uuid(); draft jsonb; req jsonb; vote jsonb; item jsonb;
  versions integer; before_orders bigint; before_lots bigint; before_wallets bigint;
begin
  perform pg_temp.check_that((select mode='off' from angler_commerce.settings),'Commerce must be off');
  perform pg_temp.check_that(not has_function_privilege('authenticated','public.angler_market_buy(uuid,integer,integer)','execute')
    and not has_function_privilege('authenticated','angler_market.activate()','execute')
    and not has_function_privilege('authenticated','angler_commerce.market(text,jsonb)','execute')
    and not has_function_privilege('authenticated','public.angler_commerce(text,jsonb)','execute')
    and not has_function_privilege('service_role','public.angler_play_receipt(text,jsonb)','execute')
    and not has_function_privilege('anon','public.angler_tips(text,jsonb)','execute'),'Purchase or anonymous write path exposed');
  insert into auth.users(id,email_confirmed_at) values(author,now()),(reader,now()),(child,now());
  perform set_config('request.jwt.claims','{}',true);
  foreach tip in array array[author,reader,child] loop
    perform set_config('request.jwt.claim.sub',tip::text,true);
    perform public.angler_register('Angler '||left(tip::text,8),'2026-11-29','2026-11-29',
      case when tip=child then (current_date-interval '12 years')::date else date '1980-01-01' end);
  end loop;
  tip:=gen_random_uuid();
  select count(*) into before_orders from angler_market.orders;
  select count(*) into before_wallets from angler_market.wallets;
  select count(*) into before_lots from angler_commerce.lots;
  draft:=jsonb_build_object('title','Free river tip','species','Esox lucius','day','2025-01-15','access','shore',
    'water',null,'technique','Follow the current from shore.');
  req:=jsonb_build_object('offer_id',tip,'expected_revision',0,'draft',draft);
  perform set_config('request.jwt.claim.sub',author::text,true);
  perform public.angler_tips('publish',req); perform public.angler_tips('publish',req);
  begin perform public.angler_tips('publish',jsonb_set(req,'{draft,price}','12')); raise exception 'Accepted a price';
  exception when sqlstate 'PT422' then null; end;
  vote:=jsonb_build_object('offer_id',tip,'expected_revision',1,'accuracy',5,'technique',4,'preview_match',3);
  begin perform public.angler_tips('rate',vote); raise exception 'Self-rating'; exception when sqlstate 'PT403' then null; end;
  perform set_config('request.jwt.claim.sub',reader::text,true);
  item:=public.angler_tips('detail',req);
  perform pg_temp.check_that(item->>'technique'=draft->>'technique' and not item ?| array['balance','price','limit','sold'],'Reader cannot read freely');
  perform public.angler_tips('rate',vote); perform public.angler_tips('rate',vote);
  begin perform public.angler_tips('rate',vote||'{"accuracy":3}'); raise exception 'Second rating'; exception when sqlstate 'PT409' then null; end;
  perform pg_temp.check_that((public.angler_tips('detail',req)#>>'{offerRating,count}')::int=1,'Duplicate rating');
  perform set_config('request.jwt.claim.sub',child::text,true);
  begin perform public.angler_tips('detail',req); raise exception 'Child read'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',author::text,true);
  perform public.angler_tips('withdraw',req);
  perform set_config('request.jwt.claim.sub',reader::text,true);
  begin perform public.angler_tips('detail',req); raise exception 'Withdrawn tip visible'; exception when sqlstate 'PT404' then null; end;
  select count(*) into versions from angler_market.versions where offer=tip and price=0 and sale_limit is null;
  perform pg_temp.check_that(versions=1 and (select count(*) from angler_market.orders)=before_orders
    and (select count(*) from angler_market.wallets)=before_wallets and (select count(*) from angler_commerce.lots)=before_lots,'Unexpected financial side effect');
end $$;
