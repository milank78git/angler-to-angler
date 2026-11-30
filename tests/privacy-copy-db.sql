-- Rewording privacy information must never rewrite an existing acknowledgement.
set local "request.jwt.claims"='{}';
insert into auth.users(id,email_confirmed_at) values
  ('00000000-0000-4000-8000-000000000941',now()),
  ('00000000-0000-4000-8000-000000000942',now());
select pg_temp.as_user(941);
select public.angler_register('Privacy returning angler','2026-11-29','2026-11-29',date '1980-01-01');
select pg_temp.check_that(public.angler_registration_profile()->>'current'='true',
  'Returning fixture did not accept the previous privacy bundle');

\ir ../supabase/migrations/20261130013857_account_privacy_copy_revision.sql

select pg_temp.check_that(not exists(select from angler_private.acceptances where privacy_revision='2026-11-30')
  and exists(select from angler_private.acceptances where user_id=auth.uid()
    and terms_revision='2026-11-29' and privacy_revision='2026-11-29'),
  'Privacy update silently acknowledged or replaced the previous bundle');
set local role authenticated;
do $$declare profile jsonb; begin
  profile:=public.angler_registration_profile();
  perform pg_temp.check_that(profile->>'current'='false',
    'Earlier privacy acknowledgement was treated as current');
  begin perform public.angler_register(null,'2026-11-29','2026-11-29',null);
    raise exception 'Earlier document revision was accepted again';
    exception when invalid_parameter_value then null; end;
  begin perform public.angler_register(null,'2026-11-30','2026-11-29',null);
    raise exception 'Mixed document revisions were accepted';
    exception when invalid_parameter_value then null; end;
  profile:=public.angler_register(null,'2026-11-30','2026-11-30',null);
  perform pg_temp.check_that(profile->>'current'='true' and profile->>'name'='Privacy returning angler',
    'Explicit current acknowledgement changed the profile or failed to restore access');
  perform public.angler_register(null,'2026-11-30','2026-11-30',null);
end $$;
select pg_temp.as_user(942);
select pg_temp.check_that(public.angler_register('Privacy new angler','2026-11-30','2026-11-30',date '1990-01-01')->>'current'='true',
  'A new account could not accept the current privacy bundle');
reset role;
select pg_temp.as_user(941);
select pg_temp.check_that((select count(*) from angler_private.acceptances where user_id=auth.uid()
    and terms_revision='2026-11-30' and privacy_revision='2026-11-30')=1
  and (select count(*) from angler_private.acceptances where user_id=auth.uid()
    and terms_revision='2026-11-29' and privacy_revision='2026-11-29')=1
  and (select born_on=date '1980-01-01' from angler_private.profiles where user_id=auth.uid()),
  'Reacceptance duplicated records, erased history or changed the private date of birth');
select pg_temp.check_that(not has_function_privilege('authenticated','angler_private.document_revision()','execute')
  and not has_function_privilege('anon','angler_private.document_revision()','execute'),
  'The revision helper became a public endpoint');
