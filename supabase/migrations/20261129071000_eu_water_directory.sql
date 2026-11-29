-- Keep retired identifiers available for existing private journals and historical references.
create function angler_atlas.eu_water(water_key text) returns boolean
language sql immutable strict set search_path='' as $$
  select split_part(water_key,':',1) in
    ('AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE');
$$;
revoke all on function angler_atlas.eu_water(text) from public,anon,authenticated;

-- Reject the whole registry before advertising or inserting any row of a mixed edition.
create or replace function angler_atlas.install(candidate jsonb, registry_text text) returns void
language plpgsql set search_path = '' as $$
declare
  entries jsonb;
begin
  if (candidate->>'format' = '1'
      and candidate->>'commit' ~ '^[a-f0-9]{40}$'
      and candidate->>'sha256' ~ '^[a-f0-9]{64}$'
      and candidate->>'asOf' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and (candidate->>'bytes')::int between 1 and 16777216
      and (candidate->>'unpacked')::int between 1 and 50331648
      and octet_length(registry_text) between 2 and 16777216
      and candidate->>'registrySha256' = encode(sha256(convert_to(registry_text,'UTF8')),'hex')) is not true then
    raise exception 'Invalid water directory manifest or registry checksum';
  end if;
  entries := registry_text::jsonb;
  if jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) = 0 then
    raise exception 'Empty water directory';
  end if;
  if exists (
    select from jsonb_array_elements(entries) e
    left join (select distinct name from pg_catalog.pg_timezone_names) z on z.name = e->>2
    where (jsonb_typeof(e) = 'array' and jsonb_array_length(e) = 3
      and e->>0 ~ '^[A-Z]{2}:[A-Z0-9]+:[A-Za-z0-9._-]{1,100}$'
      and angler_atlas.eu_water(e->>0) and length(trim(e->>1)) between 1 and 400 and z.name is not null) is not true
  ) then raise exception 'Invalid water identity, label or timezone'; end if;
  insert into angler_discussions.waters(key,zone)
    select e->>0,e->>2 from jsonb_array_elements(entries) e
    on conflict (key) do update set zone=excluded.zone where angler_discussions.waters.zone<>excluded.zone;
  insert into angler_public_cards.waters(key,label)
    select e->>0,e->>1 from jsonb_array_elements(entries) e
    on conflict (key) do update set label=excluded.label where angler_public_cards.waters.label<>excluded.label;
  insert into angler_atlas.release(singleton,manifest) values(true,candidate)
    on conflict(singleton) do update set manifest=excluded.manifest;
end $$;

create or replace function angler_activity.top_waters() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare period date := (date_trunc('month', (timezone('Europe/Prague',now())::date-7)::timestamp)-interval '1 month')::date;
begin
  perform angler_groups_private.subject();
  return jsonb_build_object('month',period,'waters',(select coalesce(jsonb_agg(to_jsonb(s) order by s.visits desc,s.water),'[]')
    from (select water,count(*) visits from angler_activity.trips
      where angler_atlas.eu_water(water) and month_start=period group by water
      having count(*)>=10 and count(distinct author) filter(where angler_activity.reviewed_contributor(author))>=5 order by visits desc,water limit 10) s));
end $$;

create or replace function angler_activity.parking_waters() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform angler_groups_private.subject();
  return (select coalesce(jsonb_agg(distinct water),'[]') from angler_activity.parking_points where angler_atlas.eu_water(water));
end $$;
