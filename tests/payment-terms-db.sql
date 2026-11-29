-- The payment terms revision must not reinterpret an earlier acknowledgement.
set local "request.jwt.claims"='{}';
select pg_temp.as_user(71);
select pg_temp.check_that((public.angler_registration_profile()->>'current')::boolean,
  'Fixture account did not hold the previous current document bundle');
\ir ../supabase/migrations/20261128171606_credit_payment_terms_revision.sql
select pg_temp.check_that(not exists(select from angler_private.acceptances where terms_revision='2026-11-28')
  and exists(select from angler_private.acceptances where user_id=auth.uid() and terms_revision='2026-11-26.2'),
  'Document revision automatically acknowledged or replaced prior acceptance');
set local role authenticated;
do $$declare profile jsonb; begin
  profile:=public.angler_registration_profile();
  perform pg_temp.check_that(profile->>'current'='false','Earlier terms silently accepted as the new payment terms');
  begin perform public.angler_commerce('status'); raise exception 'Outdated terms entered the marketplace';
    exception when insufficient_privilege then null; end;
  begin perform public.angler_register(null,'2026-11-26.2','2026-11-26.2',null);
    raise exception 'Earlier document revision accepted again'; exception when invalid_parameter_value then null; end;
  begin perform public.angler_register(null,'2026-11-28','2026-11-26.2',null);
    raise exception 'Mixed shared document revisions accepted'; exception when invalid_parameter_value then null; end;
  profile:=public.angler_register(null,'2026-11-28','2026-11-28',null);
  perform pg_temp.check_that(profile->>'current'='true','Explicit current acknowledgement did not restore access');
  perform public.angler_register(null,'2026-11-28','2026-11-28',null);
end $$;
reset role;
select pg_temp.check_that((select count(*) from angler_private.acceptances
  where user_id=auth.uid() and terms_revision='2026-11-28' and privacy_revision='2026-11-28')=1
  and exists(select from angler_private.acceptances where user_id=auth.uid()
    and terms_revision='2026-11-26.2' and privacy_revision='2026-11-26.2'),
  'Reacceptance was not idempotent or erased the previously accepted revision');
select pg_temp.check_that(not has_function_privilege('authenticated','angler_private.document_revision()','execute'),
  'The revision helper became a public endpoint');

-- Only disposable fixture accounts explicitly acknowledge the new bundle here,
-- keeping subsequent multi-session tests focused on their respective behaviors.
do $$declare actor uuid; begin
  for actor in select p.user_id from angler_private.profiles p join auth.users u on u.id=p.user_id
    where p.born_on is not null and u.email_confirmed_at is not null
  loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    perform public.angler_register(null,'2026-11-28','2026-11-28',null);
  end loop;
end $$;
