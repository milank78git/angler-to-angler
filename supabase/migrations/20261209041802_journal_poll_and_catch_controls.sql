-- Group posts carry a date without a location. Activity records have a registered water zone.
create function angler_private.fishing_day_allowed(day date, zone text, instant timestamptz)
returns boolean language sql stable set search_path='' as $$
  select coalesce(isfinite(day) and day <= (instant at time zone zone)::date, false)
$$;
revoke all on function angler_private.fishing_day_allowed(date,text,timestamptz) from public,anon,authenticated;

create or replace function public.angler_group_catch_post(group_id uuid,request_id uuid,day date,species text,length_mm integer,photo text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=angler_private.group_subject(group_id,'catch',true);
  is_owner boolean:=angler_groups_private.require_group_access(group_id,actor); pixels bytea;
begin
  if not angler_private.fishing_day_allowed(day,'Pacific/Kiritimati',now()) or length(photo)>65536 then
    raise exception 'Invalid catch' using errcode='22023';
  end if;
  pixels:=decode(photo,'base64');
  insert into angler_groups_private.catch_posts as p(group_id,author,member_id,request_id,caught,species,length_mm,photo,parental_share)
    values($1,actor,case when not is_owner then actor end,$2,$3,$4,$5,pixels,public.angler_registration_profile()->>'ageBand'='child')
    on conflict on constraint catch_posts_author_request_id_key do nothing;
  if not found and not exists(select from angler_groups_private.catch_posts p where p.author=actor and p.request_id=$2
    and p.group_id=$1 and p.caught=$3 and p.species=$4 and p.length_mm is not distinct from $5 and p.photo is not distinct from pixels) then
    raise exception 'Changed catch request' using errcode='PT409';
  end if;
  return jsonb_build_object('id',$2);
end $$;

create or replace function angler_activity.change(id uuid,expected int,w text,m date,s text,
  k angler_activity.method,n int) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject(); r angler_activity.trips;
begin
  s:=angler_activity.target_key(s);
  if id is null or expected is null or expected<0 or num_nonnulls(w,m,s,k,n) not in (0,5) then
    raise exception 'Invalid contribution' using errcode='PT422';
  end if;
  if w is not null and (not exists(select from angler_discussions.waters where key=w
        and angler_private.fishing_day_allowed(m,zone,statement_timestamp()))
      or extract(day from m)<>1 or m<date '1900-01-01'
      or n not between 0 and 100000) then
    raise exception 'Invalid water, month or count' using errcode='PT422';
  end if;
  if w is not null and expected=0 then
    insert into angler_activity.trips(author,trip) values(actor,id) on conflict do nothing;
  end if;
  select * into r from angler_activity.trips where author=actor and trip=id for update;
  if not found then raise exception 'Contribution unavailable' using errcode='PT404'; end if;
  if row(r.water,r.month_start,r.target,r.method,r.fish) is not distinct from row(w,m,s,k,n)
     and r.revision in (expected, expected::bigint+1) then return angler_activity.receipt(r); end if;
  if expected<>r.revision then raise exception 'Contribution changed' using errcode='PT409'; end if;
  update angler_activity.trips set water=w,month_start=m,target=s,method=k,fish=n,revision=revision+1
    where author=actor and trip=id returning * into r;
  return angler_activity.receipt(r);
end
$$;

-- Both device-key readers use the current profile, acknowledgement and subscription.
create function angler_private.signal_watch(device_key uuid)
returns table(owner_id uuid, general boolean, water_keys text[], community boolean)
language sql stable security invoker set search_path='' as $$
  select w.owner_id,angler_private.age_years(p.born_on)>=15,w.water_keys,w.community
    from angler_discussions.post_watches w join angler_private.profiles p on p.user_id=w.owner_id
    join auth.users u on u.id=p.user_id and u.email_confirmed_at is not null
    where w.digest=sha256(convert_to($1::text,'UTF8')) and w.expires_at>now() and p.born_on is not null
    and exists(select from angler_private.acceptances a where a.user_id=p.user_id
      and a.terms_revision=angler_private.document_revision() and a.privacy_revision=angler_private.document_revision())
$$;
revoke all on function angler_private.signal_watch(uuid) from public,anon,authenticated;

create or replace function public.angler_post_signal(device_key uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor uuid; favourites text[]; signal jsonb;
begin
  select owner_id,water_keys into actor,favourites from angler_private.signal_watch(device_key) where general;
  if actor is null then raise exception 'Subscription unavailable' using errcode='PT403'; end if;
  select jsonb_build_object('position',position::text,'water',water) into signal
    from angler_discussions.posts where water=any(favourites) and author_id<>actor and body is not null
    order by position desc limit 1;
  return coalesce(signal,'{"position":"0"}'::jsonb);
end $$;

create or replace function public.angler_community_signal(device_key uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid; general boolean;
begin
  select w.owner_id,w.general into actor,general from angler_private.signal_watch(device_key) w where w.community;
  if actor is null then raise exception 'Subscription unavailable' using errcode='PT403'; end if;
  return (with groups as (
    select g.id, general or exists(select from angler_private.group_permissions p where p.child=actor and p.group_id=g.id and p.kind='tip') as tips,
      general or exists(select from angler_private.group_permissions p where p.child=actor and p.group_id=g.id and p.kind='catch') as catches
    from angler_groups_private.groups g where g.owner_id=actor or exists(
      select from angler_groups_private.members m where m.user_id=actor and m.group_id=g.id)
  ) select jsonb_build_object(
    'messages',coalesce((select max(e.position) from angler_messages.threads t join angler_messages.entries e on e.thread=t.id
      join angler_private.profiles peer on peer.user_id=case when t.first_user=actor then t.second_user else t.first_user end
      where general and angler_private.age_years(peer.born_on)>=15 and actor in (t.first_user,t.second_user) and e.from_first<>(actor=t.first_user)
      and not (t.first_blocks or t.second_blocks) and e.position>case when t.first_user=actor then t.first_read else t.second_read end),0),
    'replies',coalesce((select max(r.position) from angler_discussions.posts q join angler_discussions.posts r on r.parent=q.id
      where general and q.author_id=actor and q.body is not null and r.author_id<>actor and r.body is not null),0),
    'tips',coalesce((select max(t.position) from angler_groups_private.tips t join groups g on g.id=t.group_id
      where g.tips and t.author_id<>actor and t.body is not null),0),
    'catches',coalesce((select max(p.position) from angler_groups_private.catch_posts p join groups g on g.id=p.group_id
      where g.catches and p.author<>actor and p.caught is not null),0),
    'weekly',coalesce((select max(e.alert_position) from angler_weekly.entries e join groups g on g.id=e.group_id
      where g.catches and e.author<>actor and not e.held and e.photo is not null),0),
    'ratings',coalesce((select max(b.position) from angler_market.tip_ratings b join angler_market.offers o on o.id=b.offer where general and o.seller=actor),0)
  ));
end $$;

-- Maintenance, old clients and new clients all mutate the same manifest rows.
alter table angler_sync.accounts add column document_revision bigint not null default 0;
create function angler_sync.bump_document_revision() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op <> 'UPDATE' or new is distinct from old then
    update angler_sync.accounts set document_revision=document_revision+1 where owner=coalesce(new.owner,old.owner);
  end if;
  return null;
end $$;
revoke all on function angler_sync.bump_document_revision() from public,anon,authenticated;
create trigger journal_manifest_changed after insert or update or delete on angler_sync.documents
  for each row execute function angler_sync.bump_document_revision();

create or replace function angler_sync.list_documents(actor uuid, args jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
    -- Keep each response under the Android bridge size limit while paging small manifests together.
    return (with candidates as (select key,revision,parts from angler_sync.documents
      where owner=actor and key>coalesce(args->>'after','') order by key limit 128),
      page as (select to_jsonb(c) as item, key,
        sum(octet_length(to_jsonb(c)::text)+1) over(order by key) as bytes from candidates c)
      select jsonb_build_object('rows',coalesce(jsonb_agg(item order by key) filter(where bytes<180000),'[]')) from page);
end $$;

-- Conditional reads share a single MVCC snapshot and never take the journal writer lock.
create function angler_sync.list_snapshot(args jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject(); account angler_sync.accounts;
  media boolean; token text; result jsonb; page jsonb; last_key text;
begin
  select * into account from angler_sync.accounts where owner=actor;
  if account.owner is null or account.erased or account.epoch is distinct from (args->>'epoch')::uuid then
    raise exception 'Journal no longer active' using errcode='PT410';
  end if;
  select started_at is not null into media from angler_sync.photo_rollout where singleton;
  token:=concat_ws('/',account.document_revision,account.deletion_floor,media);
  result:=jsonb_build_object('listRevision',token,'floor',account.deletion_floor);
  if media then
    result:=result || jsonb_build_object('photoFormat',2,'photoRevision',account.photo_revision::text);
  end if;
  if coalesce(args->>'after','')='' and args->>'ifRevision'=token then
    return result || '{"unchanged":true}'::jsonb;
  end if;
  page:=angler_sync.list_documents(actor,args)->'rows';
  last_key:=page->-1->>'key';
  if media then
    select coalesce(jsonb_agg(r || jsonb_build_object('format',case when d.photo_format then 2 else 1 end,
      'legacy',d.legacy_base) order by d.key),'[]') into page from jsonb_array_elements(page) r
      join angler_sync.documents d on d.owner=actor and d.key=r->>'key';
  end if;
  return result || jsonb_build_object('rows',page,'more',exists(select from angler_sync.documents
    where owner=actor and key>last_key));
end $$;
revoke all on function angler_sync.list_snapshot(jsonb) from public,anon,authenticated;
grant execute on function angler_sync.list_snapshot(jsonb) to authenticated;

-- Existing installations keep their wire contract. Old servers ignore the optional list argument.
create or replace function public.angler_journal_sync(op text,args jsonb) returns jsonb
language sql security invoker set search_path='' as $$
  select case when op='list' and args->>'format'='2' and args ? 'ifRevision'
    then angler_sync.list_snapshot(args) else angler_sync.journal(op,args) end
$$;
