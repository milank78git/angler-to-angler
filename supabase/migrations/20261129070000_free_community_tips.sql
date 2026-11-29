-- Close both purchase channels, including requests from previously installed APKs.
update angler_commerce.settings set mode='off';
alter table angler_commerce.settings add constraint community_tips_only check (mode='off');
revoke all on function public.angler_commerce(text,jsonb), angler_commerce.market(text,jsonb),
  public.angler_market_buy(uuid,integer,integer), angler_market.buy(uuid,integer,integer),
  public.angler_market_activate(), angler_market.activate(),
  public.angler_market_publish(uuid,integer,jsonb), angler_market.publish(uuid,integer,jsonb),
  public.angler_market_rate(uuid,integer,integer,integer), angler_market.rate(uuid,integer,integer,integer)
  from public,anon,authenticated;
revoke all on function public.angler_play_receipt(text,jsonb) from public,anon,authenticated,service_role;

-- Preserve old revisions and orders. New versions are free and have no stock limit.
alter table angler_market.versions drop constraint versions_price_check,
  add constraint versions_price_check check (price between 0 and 100 and (price>0 or sale_limit is null));
create or replace function angler_market.publish_validated_draft(offer_id uuid, expected_revision integer, draft jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject(); o angler_market.offers; v angler_market.versions;
  zone text := coalesce(draft->>'timeZone', 'Europe/Prague');
  new_offer boolean:=false; prior angler_market.versions;
begin
 if offer_id is null or expected_revision is null or expected_revision<0 or jsonb_typeof(draft) is distinct from 'object'
   or length(draft::text)>16000 then raise exception 'Invalid offer' using errcode='PT422'; end if;
 -- Legacy clients omit timeZone. New clients send the selected venue zone or the device zone for a private location.
 if draft->>'water' is not null then
   select w.zone into zone from angler_discussions.waters w where w.key=draft->>'water';
   if zone is null then raise exception 'Unknown water time zone' using errcode='PT422'; end if;
 end if;
 if length(zone)>80 or not exists(select from pg_catalog.pg_timezone_names where name=zone)
    then raise exception 'Invalid fishing time zone' using errcode='PT422'; end if;
 draft:=draft-'timeZone';
 v.title:=btrim(draft->>'title'); v.species:=btrim(draft->>'species'); v.access:=draft->>'access';
 v.water:=draft->>'water'; v.trip_day:=(draft->>'day')::date; v.technique:=btrim(draft->>'technique');
 v.price:=(draft->>'price')::integer; v.sale_limit:=(draft->>'limit')::integer;
 if (v.trip_day between date '1900-01-01' and (statement_timestamp() at time zone zone)::date
    and length(v.title) between 1 and 80 and length(v.species) between 1 and 60
    and length(v.technique) between 10 and 2000 and v.access in ('shore','boat','both')
    and v.price between 0 and 100 and (v.sale_limit is null or v.sale_limit between 1 and 10000)) is not true
    or (v.water is not null and not exists(select from angler_public_cards.waters where key=v.water))
    or draft<>jsonb_build_object('title',v.title,'species',v.species,'access',v.access,'day',v.trip_day,
       'water',v.water,'technique',v.technique,'price',v.price,'limit',v.sale_limit)
 then raise exception 'Invalid technique offer' using errcode='PT422'; end if;
 if expected_revision=0 then
   insert into angler_market.offers(id,seller) values(offer_id,actor) on conflict do nothing returning * into o;
   new_offer:=found;
 end if;
 if not new_offer then
   select * into o from angler_market.offers where id=offer_id and seller=actor for update;
   if not found or o.withdrawn then raise exception 'Offer unavailable' using errcode='PT404'; end if;
   select * into prior from angler_market.versions where offer=offer_id and revision=o.revision;
   v.offer:=offer_id; v.revision:=o.revision;
   if expected_revision in (o.revision,o.revision-1) and prior is not distinct from v then
     return jsonb_build_object('id',o.id,'revision',o.revision);
   end if;
   if o.revision<>expected_revision or v.sale_limit<o.sold then raise exception 'Offer changed' using errcode='PT409'; end if;
   update angler_market.offers set revision=revision+1 where id=offer_id returning * into o;
 end if;
 v.offer:=offer_id; v.revision:=o.revision;
 insert into angler_market.versions select v.*;
 return jsonb_build_object('id',o.id,'revision',o.revision);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
 raise exception 'Invalid offer value' using errcode='PT422';
end$$;


-- Preserve existing scores without creating orders for new readers.
create table angler_market.tip_ratings (
  offer uuid not null references angler_market.offers(id) on delete cascade,
  reader uuid not null references angler_private.profiles(user_id) on delete cascade,
  accuracy smallint not null check(accuracy between 1 and 5),
  technique smallint not null check(technique between 1 and 5),
  match smallint not null check(match between 1 and 5),
  position bigint not null default nextval('angler_market.rating_positions'),
  primary key(offer,reader)
);
alter table angler_market.tip_ratings enable row level security;
revoke all on angler_market.tip_ratings from public,anon,authenticated;
insert into angler_market.tip_ratings(offer,reader,accuracy,technique,match,position)
  select offer,buyer,rating_accuracy,rating_technique,rating_match,coalesce(rating_position,nextval('angler_market.rating_positions'))
  from angler_market.orders where buyer is not null and rating_accuracy is not null;
create trigger limit_tip_ratings after insert on angler_market.tip_ratings for each row
  execute function angler_private.limit_write('ratings','40');

-- Only explicitly authored tip fields are shared. No balance or order is needed to read.
create function angler_market.free_preview(o angler_market.offers, v angler_market.versions) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',o.id,'revision',v.revision,'title',v.title,'species',v.species,
   'day',v.trip_day,'water',v.water,'access',v.access,'withdrawn',o.withdrawn,
   'author',(select display_name from angler_private.profiles where user_id=o.seller),
   'offerRating',(select jsonb_build_object('count',count(*),'average',round(avg(r.accuracy+r.technique+r.match)/3,1))
                  from angler_market.tip_ratings r where r.offer=o.id))
$$;
revoke all on function angler_market.free_preview(angler_market.offers,angler_market.versions) from public,anon,authenticated;

-- The common community identity check enforces current consent, verified email and age.
create function public.angler_tips(op text,args jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=angler_groups_private.subject(); target uuid:=(args->>'offer_id')::uuid;
  o angler_market.offers; v angler_market.versions; r angler_market.tip_ratings;
  shelf text:=coalesce(args->>'shelf','browse'); water_key text:=args->>'water';
  cursor_pos bigint:=(args->>'before')::bigint; a integer; b integer; c integer;
begin
  if op='count' then
    return (select jsonb_build_object('count',count(*)) from angler_market.offers s
      join angler_market.versions rv on rv.offer=s.id and rv.revision=s.revision
      where not s.withdrawn and rv.water=water_key);
  elsif op='list' then
    if shelf not in ('browse','mine','archive') then raise exception 'Invalid shelf' using errcode='PT422'; end if;
    return (with batch as (
      select s.position,angler_market.free_preview(s,rv) as item
      from angler_market.offers s left join angler_market.orders own on shelf='archive' and own.offer=s.id and own.buyer=actor
      join angler_market.versions rv on rv.offer=s.id and rv.revision=case when shelf='archive' then own.revision else s.revision end
      where (case when shelf='mine' then s.seller=actor when shelf='archive' then own.id is not null else not s.withdrawn end)
        and (water_key is null or rv.water=water_key) and (cursor_pos is null or s.position<cursor_pos)
      order by s.position desc limit 21), shown as (select * from batch order by position desc limit 20)
      select jsonb_build_object('hasArchive',exists(select from angler_market.orders where buyer=actor),'items',coalesce(jsonb_agg(item order by position desc),'[]'),
        'next',case when (select count(*) from batch)>20 then min(position)::text end) from shown);
  elsif op='archive' then
    select rv.* into v from angler_market.orders own join angler_market.versions rv
      on rv.offer=own.offer and rv.revision=own.revision where own.buyer=actor and own.offer=target;
    if not found then raise exception 'Tip unavailable' using errcode='PT404'; end if;
    select * into strict o from angler_market.offers where id=target;
    return angler_market.free_preview(o,v)||jsonb_build_object('mine',false,'technique',v.technique);
  elsif op='publish' then
    if jsonb_typeof(args->'draft') is distinct from 'object' or (args->'draft') ?| array['price','limit'] then
      raise exception 'Invalid free tip' using errcode='PT422'; end if;
    return angler_market.publish(target,(args->>'expected_revision')::integer,(args->'draft')||'{"price":0,"limit":null}'::jsonb);
  elsif op='withdraw' then
    return angler_market.withdraw(target);
  elsif op not in ('detail','rate') or op is null then
    raise exception 'Unknown tip operation' using errcode='PT422';
  end if;
  select * into o from angler_market.offers where id=target for share;
  if not found or (o.withdrawn and o.seller is distinct from actor) then
    raise exception 'Tip unavailable' using errcode='PT404'; end if;
  if op='detail' then
    select * into strict v from angler_market.versions where offer=o.id and revision=o.revision;
    return angler_market.free_preview(o,v)||jsonb_build_object('mine',o.seller=actor,'technique',v.technique,
      'myRating',(select jsonb_build_object('accuracy',t.accuracy,'technique',t.technique,'match',t.match)
                  from angler_market.tip_ratings t where t.offer=o.id and t.reader=actor));
  end if;
  if o.seller=actor or o.withdrawn then raise exception 'Cannot rate own or withdrawn tip' using errcode='PT403'; end if;
  if o.revision is distinct from (args->>'expected_revision')::integer then raise exception 'Tip changed' using errcode='PT409'; end if;
  a:=(args->>'accuracy')::integer; b:=(args->>'technique')::integer; c:=(args->>'preview_match')::integer;
  if (a between 1 and 5 and b between 1 and 5 and c between 1 and 5) is not true then
    raise exception 'Invalid rating' using errcode='PT422'; end if;
  insert into angler_market.tip_ratings(offer,reader,accuracy,technique,match) values(target,actor,a,b,c)
    on conflict(offer,reader) do nothing;
  select * into strict r from angler_market.tip_ratings where offer=target and reader=actor;
  if (r.accuracy,r.technique,r.match)<>(a,b,c) then raise exception 'Already rated' using errcode='PT409'; end if;
  return jsonb_build_object('rated',true);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Invalid input' using errcode='PT422';
end $$;
revoke all on function public.angler_tips(text,jsonb) from public,anon,authenticated;
grant execute on function public.angler_tips(text,jsonb) to authenticated;

create or replace function angler_private.document_revision() returns text language sql immutable set search_path=''
as $$select '2026-11-29'::text$$;

-- Notify authors of new ratings without emitting sale notifications.
create or replace function public.angler_community_signal(device_key uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid; general boolean;
begin
  select w.owner_id,angler_private.age_years(p.born_on)>=15 into actor,general
    from angler_discussions.post_watches w join angler_private.profiles p on p.user_id=w.owner_id
    join auth.users u on u.id=p.user_id and u.email_confirmed_at is not null
    where w.digest=sha256(convert_to($1::text,'UTF8')) and w.expires_at>now() and w.community
    and p.born_on is not null and exists(select from angler_private.acceptances a where a.user_id=p.user_id
      and a.terms_revision=angler_private.document_revision() and a.privacy_revision=angler_private.document_revision());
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

-- Keep corrected underage accounts out of public tip ratings, as for other community content.
create function angler_market.remove_child_tip_ratings() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from angler_market.tip_ratings where reader=new.user_id;
  return new;
end $$;
revoke all on function angler_market.remove_child_tip_ratings() from public,anon,authenticated;
create trigger remove_child_tip_ratings after update of born_on on angler_private.profiles
  for each row when (old.born_on is distinct from new.born_on and angler_private.age_years(new.born_on)<15)
  execute function angler_market.remove_child_tip_ratings();
