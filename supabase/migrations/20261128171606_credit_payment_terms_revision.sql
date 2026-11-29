-- Publish the new immutable document bundle. Existing acknowledgements remain
-- historical; users must explicitly accept the current terms and notice bundle.
create or replace function angler_private.document_revision() returns text language sql immutable set search_path=''
as $$select '2026-11-28'::text$$;
