-- Publish the corrected account privacy wording as a new immutable bundle.
-- Earlier acknowledgements remain historical until the account holder reviews this revision.
create or replace function angler_private.document_revision() returns text language sql immutable set search_path=''
as $$select '2026-11-30'::text$$;
