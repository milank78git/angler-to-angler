\ir ../supabase/migrations/20261209041802_journal_poll_and_catch_controls.sql
discard plans;

-- This fixture also runs independently after the historical payment and account upgrades.
create function pg_temp.expect_true(ok boolean, detail text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', detail; end if; end $$;
set local "request.jwt.claims"='{}';
insert into auth.users(id,email_confirmed_at) values
  ('00000000-0000-4000-8000-000000000951',now()),
  ('00000000-0000-4000-8000-000000000952',now()),
  ('00000000-0000-4000-8000-000000000953',now());
insert into angler_discussions.waters(key,zone) values('FI:TEST:midnight','Europe/Helsinki');
set local role authenticated;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000952';
select public.angler_register('Signal author','2026-11-30','2026-11-30','1980-01-01');
select public.angler_discussion_post('FI:TEST:midnight',null,gen_random_uuid(),'Midnight fixture',null);
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000951';
select public.angler_register('Midnight angler','2026-11-30','2026-11-30','1980-01-01');
select public.angler_watch_favourites('f1000000-0000-4000-8000-000000000951',array['FI:TEST:midnight']);
select public.angler_watch_community('c1000000-0000-4000-8000-000000000951');
reset role;

-- Explicit instants exercise the Prague + 1 date on both sides of the summer time change.
do $$
declare stamp timestamptz; prague date; eastern text;
begin
  foreach stamp in array array['2026-11-30 22:30Z'::timestamptz,'2026-05-31 21:30Z'::timestamptz] loop
    prague:=(stamp at time zone 'Europe/Prague')::date;
    foreach eastern in array array['Europe/Helsinki','Europe/Athens','Europe/Bucharest','Europe/Sofia',
        'Europe/Vilnius','Asia/Nicosia','Pacific/Kiritimati'] loop
      perform pg_temp.expect_true(angler_private.fishing_day_allowed(prague+1,eastern,stamp),eastern);
    end loop;
    perform pg_temp.expect_true(not angler_private.fishing_day_allowed(prague+1,'Europe/Prague',stamp)
      and not angler_private.fishing_day_allowed(prague+2,'Pacific/Kiritimati',stamp),'Future day accepted');
  end loop;
end $$;
set local role authenticated;
do $$
declare g uuid:=gen_random_uuid(); last_day date:=(now() at time zone 'Pacific/Kiritimati')::date;
  month_start date:=date_trunc('month',now() at time zone 'Europe/Helsinki')::date;
begin
  perform public.angler_group_create(g,'Night fishing');
  perform public.angler_group_catch_post(g,gen_random_uuid(),last_day,'Perch',null,null);
  begin perform public.angler_group_catch_post(g,gen_random_uuid(),last_day+1,'Perch',null,null);
    raise exception 'Future group catch accepted'; exception when sqlstate '22023' then null; end;
  perform public.angler_activity_change(gen_random_uuid(),0,'FI:TEST:midnight',month_start,'pike','fly',1);
  begin perform public.angler_activity_change(gen_random_uuid(),0,'FI:TEST:midnight',
      (month_start+interval '1 month')::date,'pike','fly',1);
    raise exception 'Future activity month accepted'; exception when sqlstate 'PT422' then null; end;
end $$;
reset role;

create function pg_temp.signals_denied() returns void language plpgsql as $$
begin
  begin perform public.angler_post_signal('f1000000-0000-4000-8000-000000000951');
    raise exception 'Ineligible post watch accepted'; exception when sqlstate 'PT403' then null; end;
  begin perform public.angler_community_signal('c1000000-0000-4000-8000-000000000951');
    raise exception 'Ineligible community watch accepted'; exception when sqlstate 'PT403' then null; end;
end $$;
set local role anon;
select pg_temp.expect_true(public.angler_post_signal('f1000000-0000-4000-8000-000000000951')->>'water'='FI:TEST:midnight',
  'Eligible subscription did not report the favourite water');
select public.angler_community_signal('c1000000-0000-4000-8000-000000000951');
reset role;
savepoint subscriber;
update auth.users set email_confirmed_at=null where id=auth.uid();
set local role anon;
select pg_temp.signals_denied();
rollback to subscriber;
delete from angler_private.acceptances where user_id=auth.uid() and privacy_revision='2026-11-30';
set local role anon;
select pg_temp.signals_denied();
rollback to subscriber;
update angler_discussions.post_watches set expires_at=now() where owner_id=auth.uid();
set local role anon;
select pg_temp.signals_denied();
rollback to subscriber;

set local role authenticated;
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000953';
select public.angler_register('Group only viewer','2026-11-30','2026-11-30',(current_date-interval '12 years')::date);
select public.angler_watch_community('c1000000-0000-4000-8000-000000000953');
set local role anon;
do $$begin
  perform public.angler_community_signal('c1000000-0000-4000-8000-000000000953');
  begin perform public.angler_post_signal('c1000000-0000-4000-8000-000000000953');
    raise exception 'Child received public post signal'; exception when sqlstate 'PT403' then null; end;
end $$;
reset role;

-- Enable directly so the reader does not inherit the writer's advisory lock in this transaction.
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000951';
insert into angler_sync.accounts(owner) values(auth.uid());
set local role authenticated;
do $$
declare args jsonb:='{"format":2,"ifRevision":null}'; first_page jsonb; page jsonb; row_args jsonb;
  lock_key bigint:=hashtextextended(current_setting('request.jwt.claim.sub'),13);
begin
  first_page:=public.angler_journal_sync('list',args);
  args:=args || jsonb_build_object('ifRevision',first_page->>'listRevision');
  page:=public.angler_journal_sync('list',args);
  perform pg_temp.expect_true(page @> '{"unchanged":true}' and not (page ? 'rows'),'Idle poll sent manifests');
  perform pg_temp.expect_true(not exists(select from pg_locks where pid=pg_backend_pid() and locktype='advisory'
    and objsubid=1 and classid=(lock_key>>32)::int::oid and objid=(lock_key & 4294967295)::oid),'Read took the writer lock');
  -- An older second phone saves, retries and later erases the journal.
  row_args:='{"key":"pref/ui.theme","revision":0,"floor":0,"parts":[]}';
  perform public.angler_journal_sync('save',row_args);
  page:=public.angler_journal_sync('list',args);
  perform pg_temp.expect_true(page#>>'{rows,0,key}'='pref/ui.theme' and page->>'more'='false'
    and page->>'listRevision'<>first_page->>'listRevision','Second device edit invisible');
  args:=args || jsonb_build_object('ifRevision',page->>'listRevision');
  perform public.angler_journal_sync('save',row_args);
  perform pg_temp.expect_true(public.angler_journal_sync('list',args) @> '{"unchanged":true}','Retry invalidated snapshot');
  perform public.angler_journal_sync('erase','{}');
  begin perform public.angler_journal_sync('list',args); raise exception 'Erased snapshot reused';
    exception when sqlstate 'PT410' then null; end;
end $$;
reset role;

-- Page across the row limit, then prune the first page or change only the photo revision.
set local "request.jwt.claim.sub"='00000000-0000-4000-8000-000000000952';
insert into angler_sync.accounts(owner) values(auth.uid());
insert into angler_sync.documents(owner,key,revision,parts)
  select auth.uid(),'pref/'||lpad(i::text,3,'0'),1,'{}' from generate_series(1,130) i;
update angler_sync.photo_rollout set started_at=now() where singleton;
do $$
declare args jsonb:='{"format":2,"ifRevision":null}'; first_page jsonb; page jsonb;
begin
  first_page:=public.angler_journal_sync('list',args);
  perform pg_temp.expect_true(jsonb_array_length(first_page->'rows')=128 and first_page->>'more'='true','First page size');
  args:=args || jsonb_build_object('ifRevision',first_page->>'listRevision');
  page:=public.angler_journal_sync('list',args || jsonb_build_object('after',first_page#>>'{rows,-1,key}'));
  perform pg_temp.expect_true(jsonb_array_length(page->'rows')=2 and page->>'more'='false'
    and page#>>'{rows,0,key}'='pref/129' and page->>'listRevision'=first_page->>'listRevision','Last page skipped');
  update angler_sync.accounts set photo_revision=photo_revision+1 where owner=auth.uid();
  page:=public.angler_journal_sync('list',args);
  perform pg_temp.expect_true(page @> '{"unchanged":true}' and page->>'photoRevision'<>first_page->>'photoRevision',
    'Photo-only change was hidden');
  delete from angler_sync.documents where owner=auth.uid() and key='pref/001';
  page:=public.angler_journal_sync('list',args);
  perform pg_temp.expect_true(page#>>'{rows,0,key}'='pref/002' and page->>'listRevision'<>first_page->>'listRevision',
    'Pruned manifest went unnoticed');
end $$;
