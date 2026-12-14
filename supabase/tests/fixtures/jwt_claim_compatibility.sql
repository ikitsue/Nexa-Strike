-- Test-only bridge for PostgREST claim settings; this is not a Supabase Auth implementation.
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '') IS NOT NULL
      THEN NULLIF(
        pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'sub',
        ''
      )::uuid
    ELSE NULLIF(
      pg_catalog.current_setting('request.jwt.claim.sub', true),
      ''
    )::uuid
  END;
$function$;

CREATE OR REPLACE FUNCTION auth.email()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '') IS NOT NULL
      THEN NULLIF(
        pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'email',
        ''
      )
    ELSE NULLIF(
      pg_catalog.current_setting('request.jwt.claim.email', true),
      ''
    )
  END;
$function$;
