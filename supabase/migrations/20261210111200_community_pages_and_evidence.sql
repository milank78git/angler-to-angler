-- The catalogue accepts water names of up to 400 Unicode characters.
create or replace function angler_groups_private.submit_evidence(catch_id uuid,species text,water text,trip_day date,trip_zone text,captured bigint,fixed bigint,
  lat100 integer,lon100 integer,accuracy integer,photo text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := angler_groups_private.subject(); pixels bytea; fingerprint bytea;
        stamp timestamptz := to_timestamp(captured/1000.0); previous angler_private.catch_evidence;
begin
  if photo is null or length(photo)>245760 then raise exception 'Invalid image' using errcode='22023'; end if;
  pixels:=decode(photo,'base64'); fingerprint:=sha256(pixels);
  perform 1 from angler_private.profiles p where p.user_id=actor for update;
  select * into previous from angler_private.catch_evidence e where e.user_id=actor and e.catch_id=$1;
  if found then
    if previous.fingerprint=fingerprint then return jsonb_build_object('outcome',previous.outcome); end if;
    raise exception 'Different submission already exists' using errcode='PT409';
  end if;
  if char_length(btrim(water)) not between 1 and 400 or water is null then
    raise exception 'Invalid water name' using errcode='PT422';
  end if;
  if (stamp between now()-interval '7 days' and now()+interval '2 minutes'
      and (stamp at time zone trip_zone)::date=trip_day
      and abs(captured::numeric-fixed::numeric)<=120000 and lat100 between -9000 and 9000
      and lon100 between -18000 and 18000 and accuracy between 0 and 100
      and octet_length(pixels) between 5 and 184320 and substring(pixels from 1 for 3)=decode('ffd8ff','hex')
      and substring(pixels from octet_length(pixels)-1 for 2)=decode('ffd9','hex')) is not true then
    raise exception 'Insufficient capture evidence' using errcode='22023';
  end if;
  if (select count(*) from angler_private.catch_evidence e where e.user_id=actor and e.outcome='pending')>=10 then
    raise exception 'Pending review limit' using errcode='PT429';
  end if;
  insert into angler_private.catch_evidence(user_id,catch_id,species,water,captured_at,photo,fingerprint,lat100,lon100,accuracy)
    values(actor,$1,btrim($2),btrim($3),stamp,pixels,fingerprint,$8,$9,$10);
  return jsonb_build_object('outcome','pending');
exception when unique_violation then raise exception 'Image already submitted' using errcode='PT409';
end;
$$;

-- Bound both row count and serialized UTF-8 bytes while retaining the existing cursor contract.
create or replace function angler_groups_private.list_tips(target uuid, older_than bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=angler_private.group_subject(target,'tip',false);
  owner boolean:=angler_groups_private.require_group_access(target,actor);
begin
  return (with batch as materialized (
    select t.position, jsonb_build_object('position',t.position::text,'mine',t.author_id=actor,
      'canRemove',owner or t.author_id=actor,'author',p.display_name,'text',t.body,
      'postedAt',floor(extract(epoch from t.posted_at)*1000)::bigint) as item
    from angler_groups_private.tips t join angler_private.profiles p on p.user_id=t.author_id
    where t.group_id=target and t.body is not null and (older_than is null or t.position<older_than)
    order by t.position desc limit 21
  ), sized as (
    select *,sum(octet_length(item::text)+2) over(order by position desc) as bytes from batch
  ), page as (
    select position,item from sized where bytes<=180000 order by position desc limit 20
  )
  select jsonb_build_object('tips',coalesce(jsonb_agg(item order by position desc),'[]'::jsonb),
    'next',case when count(*)<(select count(*) from batch) then min(position)::text end) from page);
end $$;

-- Use a stable UUID cursor and aggregate reviews only for the selected points.
create index parking_water_page on angler_activity.parking_points(water,id);

create function angler_activity.parking_page(w text,after_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject();
begin
  return (with batch as materialized (
    select a.id,a.name,a.lat,a.lon,a.revision,coalesce(a.creator=actor,false) as "canEdit"
    from angler_activity.parking_points a
    where a.water=w and (after_id is null or a.id>after_id) order by a.id limit 51
  ), page as (
    select * from batch order by id limit 50
  ), items as (
    select p.*,s.average,s.votes,s.notes from page p cross join lateral (
      select round(avg(r.stars),1) as average,count(r.stars) as votes,count(r.note) as notes
      from angler_activity.parking_reviews r where r.point=p.id
    ) s
  )
  select jsonb_build_object('points',coalesce(jsonb_agg(to_jsonb(items) order by id),'[]'::jsonb),
    'next',case when (select count(*) from batch)>50 then (select id from page order by id desc limit 1) end)
  from items);
end $$;

create or replace function angler_activity.parking_list(w text) returns jsonb
language sql stable set search_path='' as $$select angler_activity.parking_page(w,null)->'points'$$;

create or replace function public.angler_parking_list(water_key text) returns jsonb
language sql stable set search_path='' as $$select angler_activity.parking_page(water_key,null)$$;

create function public.angler_parking_list(water_key text,after_id uuid) returns jsonb
language sql stable set search_path='' as $$select angler_activity.parking_page(water_key,after_id)$$;

revoke all on function angler_activity.parking_page(text,uuid),public.angler_parking_list(text,uuid) from public,anon;
grant execute on function angler_activity.parking_page(text,uuid),public.angler_parking_list(text,uuid) to authenticated;

-- Free registrations have no financial side effects. Preserve historical ledger entries.
drop trigger credit_registered_profile on angler_private.profiles;

-- The profile card uses ratings from the current free tip service, including migrated ratings.
create or replace function angler_market.author_rating(author_id uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('count',count(*),'average',round(avg(r.accuracy+r.technique+r.match)/3,1),
    'accuracy',round(avg(r.accuracy),1),'technique',round(avg(r.technique),1),'match',round(avg(r.match),1))
  from angler_market.tip_ratings r join angler_market.offers o on o.id=r.offer where o.seller=author_id
$$;
