\ir ../supabase/migrations/20261210111200_community_pages_and_evidence.sql
\ir ../supabase/migrations/20261210122500_retire_commerce_access.sql
savepoint community_page_fixture;
set local "request.jwt.claims"='{}';
insert into auth.users(id,email_confirmed_at) values
  ('00000000-0000-4000-8000-000000000981',now()),('00000000-0000-4000-8000-000000000982',now());
set local role authenticated;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000982';
select public.angler_register('Page reviewer','2026-11-30','2026-11-30','1980-01-01');
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000981';
select public.angler_register('Page author','2026-11-30','2026-11-30','1980-01-01');
select public.angler_group_create('b1000000-0000-4000-8000-000000000981','Page test');
do $$
declare stamp bigint:=floor(extract(epoch from now())*1000); pixels text:=replace(encode(
  decode('ffd8ff'||repeat('00',184315)||'ffd9','hex'),'base64'),chr(10),'');
  water text:=repeat(chr(128031),400);
begin
  perform public.angler_evidence_submit(gen_random_uuid(),'Perch',water,(now() at time zone 'UTC')::date,
    'UTC',stamp,stamp,5000,1400,10,pixels);
  begin
    perform public.angler_evidence_submit(gen_random_uuid(),'Perch',water||'x',(now() at time zone 'UTC')::date,
      'UTC',stamp,stamp,5000,1400,10,pixels);
    raise exception 'Accepted a water outside the catalogue limit';
  exception when sqlstate 'PT422' then null; end;
end $$;
reset role;
update angler_private.catch_evidence set submitted_at='2000-01-01' where user_id=auth.uid();
insert into angler_private.catch_reviewers values ('00000000-0000-4000-8000-000000000982');
do $$begin
  if exists(select from angler_commerce.holders where holder=auth.uid()) then
    raise exception 'Free profile received a commerce account'; end if;
end $$;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000981';
select public.angler_tips('publish',jsonb_build_object('offer_id','c1000000-0000-4000-8000-000000000981',
  'expected_revision',0,'draft',jsonb_build_object('title','River tip','species','Esox lucius','day','2025-01-15',
    'access','shore','water',null,'technique','Observe the current from shore.')));
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000982';
select public.angler_tips('rate','{"offer_id":"c1000000-0000-4000-8000-000000000981","expected_revision":1,"accuracy":5,"technique":4,"preview_match":3}');
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000981';
do $$begin
  if (public.angler_card()->'authorRating') is distinct from
    '{"count":1,"average":4,"accuracy":5,"technique":4,"match":3}'::jsonb then
    raise exception 'Profile did not include the free tip rating'; end if;
end $$;
do $$
declare endpoint regprocedure;
begin
  foreach endpoint in array array[
    'public.angler_market_list(text,bigint)', 'angler_market.list_items(text,bigint)',
    'public.angler_market_detail(uuid)', 'angler_market.detail(uuid)',
    'public.angler_market_discover(text,bigint)', 'angler_market.discover(text,bigint)',
    'public.angler_market_withdraw(uuid)', 'angler_market.withdraw(uuid)'
  ]::regprocedure[] loop
    if has_function_privilege('authenticated', endpoint, 'execute') or has_function_privilege('anon', endpoint, 'execute') then
      raise exception 'Retired commerce function remains available to clients: %', endpoint; end if;
  end loop;
end $$;
set local role authenticated;
select public.angler_tips('withdraw','{"offer_id":"c1000000-0000-4000-8000-000000000981"}');
reset role;
set local "request.jwt.claim.sub"='';
insert into angler_discussions.waters(key,zone) values('PL:TEST:pages','Europe/Warsaw');
insert into angler_activity.parking_points(id,water,lat,lon,name)
  select gen_random_uuid(),'PL:TEST:pages',50,14+i*0.001,'Parking '||i from generate_series(1,51) i;
-- Exercise the byte budget below the transport limit, using valid multi-byte text.
insert into angler_groups_private.tips(group_id,author_id,request_id,body)
  select 'b1000000-0000-4000-8000-000000000981','00000000-0000-4000-8000-000000000981',
    gen_random_uuid(),repeat(chr(128031),3000) from generate_series(1,16);
set local role authenticated;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000982';
do $$
declare result jsonb:=public.angler_evidence_review();
begin
  if result#>>'{item,water}' is distinct from repeat(chr(128031),400)
    or length(result#>>'{item,photo}')<>245760 or octet_length(result::text)>262144 then
    raise exception 'Largest supported review must fit in an Android response'; end if;
end $$;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000981';
do $$
declare first_page jsonb; second_page jsonb; combined jsonb; gid uuid:='b1000000-0000-4000-8000-000000000981';
begin
  first_page:=public.angler_parking_list('PL:TEST:pages');
  second_page:=public.angler_parking_list('PL:TEST:pages',(first_page->>'next')::uuid);
  combined:=(first_page->'points')||(second_page->'points');
  if jsonb_array_length(first_page->'points')<>50 or jsonb_array_length(second_page->'points')<>1
    or second_page->>'next' is not null or (select count(distinct value->>'id') from jsonb_array_elements(combined))<>51
    then raise exception 'Parking cursor skipped or duplicated an entry'; end if;
  first_page:=public.angler_group_tips(gid);
  second_page:=public.angler_group_tips(gid,(first_page->>'next')::bigint);
  combined:=(first_page->'tips')||(second_page->'tips');
  if first_page->>'next' is null or octet_length(first_page::text)>180100 or second_page->>'next' is not null
    or (select count(distinct value->>'position') from jsonb_array_elements(combined))<>16 then
    raise exception 'Tip page byte budget or cursor violated'; end if;
end $$;
rollback to community_page_fixture;
