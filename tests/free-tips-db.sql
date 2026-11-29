-- Model a limited pilot tip that already has a reader, a rating, and a later revision.
create temporary table previous_tip as select gen_random_uuid() author, gen_random_uuid() reader, gen_random_uuid() id;
do $$
declare old previous_tip; person uuid;
begin
  select * into strict old from previous_tip;
  foreach person in array array[old.author,old.reader] loop
    insert into auth.users(id,email_confirmed_at) values(person,now());
    perform set_config('request.jwt.claims','{}',true);
    perform set_config('request.jwt.claim.sub',person::text,true);
    perform public.angler_register('Pilot '||left(person::text,8),'2026-11-28','2026-11-28',date '1980-01-01');
  end loop;
  insert into angler_market.offers(id,seller,revision,sold) values(old.id,old.author,2,1);
  insert into angler_market.versions(offer,revision,title,species,access,trip_day,technique,price,sale_limit)
    values(old.id,1,'Historical tip','Esox lucius','shore','2025-01-01','Original description.',12,1),
          (old.id,2,'Historical tip','Esox lucius','shore','2025-01-01','Latest description.',24,1);
  insert into angler_market.orders(buyer,offer,revision) values(old.reader,old.id,1);
  update angler_market.orders set rating_accuracy=4,rating_technique=3,rating_match=5 where offer=old.id;
end $$;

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

-- A current reader sees the published revision. Only the original reader can retrieve the older copy.
do $$
declare prev previous_tip; request jsonb; user_id uuid; item jsonb;
begin
  select * into strict prev from previous_tip;
  request:=jsonb_build_object('offer_id',prev.id);
  foreach user_id in array array[prev.reader,prev.author] loop
    perform set_config('request.jwt.claim.sub',user_id::text,true);
    perform public.angler_register(null,'2026-11-29','2026-11-29',null);
  end loop;
  begin perform public.angler_tips('archive',request); raise exception 'Another account read the archive';
  exception when sqlstate 'PT404' then null; end;
  perform set_config('request.jwt.claim.sub',prev.reader::text,true);
  item:=public.angler_tips('detail',request);
  perform pg_temp.check_that(item->>'technique'='Latest description.' and item#>>'{myRating,match}'='5',
    'Limited tip was locked or the historical rating was lost');
  perform pg_temp.check_that(public.angler_tips('archive',request)->>'technique'='Original description.',
    'Historical access returned the wrong revision');
  perform set_config('request.jwt.claim.sub',prev.author::text,true);
  perform public.angler_tips('withdraw',request);
  perform set_config('request.jwt.claim.sub',prev.reader::text,true);
  perform pg_temp.check_that(public.angler_tips('archive',request)->>'technique'='Original description.',
    'Withdrawal revoked existing private access');
  begin perform public.angler_tips('detail',request); raise exception 'Withdrawn revision still public';
  exception when sqlstate 'PT404' then null; end;
end $$;

\ir ../supabase/migrations/20261129071000_eu_water_directory.sql

-- An upgrade may retain old targets but can never announce a new mixed-region registry.
do $$
declare rows text; metadata jsonb; testkey text := 'IE:TEST:eu-only'; old_manifest jsonb;
begin
  select public.angler_water_manifest() into old_manifest;
  perform pg_temp.check_that(angler_atlas.eu_water('CZ:401009') and not angler_atlas.eu_water('US-MT:39754243')
    and not angler_atlas.eu_water('GB:DAERA:old'), 'Unexpected catalogue geography');
  rows := jsonb_build_array(jsonb_build_array(testkey,'River','Europe/Dublin'),
    jsonb_build_array('GB:TEST:retired','Old','Europe/London'))::text;
  metadata:=jsonb_build_object('format',1,'commit',repeat('a',40),'sha256',repeat('a',64),'asOf','2026-11-29',
    'bytes',10,'unpacked',20,'registrySha256',encode(sha256(convert_to(rows,'UTF8')),'hex'));
  begin
    perform angler_atlas.install(metadata,rows);
    raise exception 'Mixed atlas accepted';
  exception when raise_exception then
    if sqlerrm <> 'Invalid water identity, label or timezone' then raise; end if;
  end;
  perform pg_temp.check_that(not exists(select from angler_discussions.waters where key=testkey)
    and public.angler_water_manifest() is not distinct from old_manifest,'Partial atlas imported');
  rows:=jsonb_build_array(jsonb_build_array(testkey,'River','Europe/Dublin'))::text;
  metadata:=metadata||jsonb_build_object('registrySha256',encode(sha256(convert_to(rows,'UTF8')),'hex'));
  perform angler_atlas.install(metadata,rows);
  perform pg_temp.check_that(exists(select from angler_discussions.waters where key=testkey)
    and public.angler_water_manifest()=metadata,'Irish edition not installed');
end $$;
