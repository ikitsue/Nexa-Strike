DO $preconditions$
BEGIN
  IF pg_catalog.to_regprocedure('public.get_my_profile()') IS NULL
    OR pg_catalog.to_regprocedure('public.consume_r2_upload_rate_limit()') IS NULL
    OR pg_catalog.to_regprocedure('public.request_r2_image_deletion(text)') IS NULL
    OR pg_catalog.to_regprocedure('private.request_r2_image_deletion_unchecked(text)') IS NULL
    OR pg_catalog.to_regprocedure('private.get_my_profile()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.consume_r2_upload_rate_limit()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.get_my_profile_for_current_user()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.consume_r2_upload_rate_limit_for_current_user()') IS NOT NULL
    OR pg_catalog.to_regprocedure('private.request_r2_image_deletion_for_current_user(text)') IS NOT NULL
  THEN
    RAISE EXCEPTION 'The reviewed authenticated RPCs and private image deletion helper are required';
  END IF;
END;
$preconditions$;

ALTER FUNCTION public.get_my_profile() SET SCHEMA private;
ALTER FUNCTION private.get_my_profile() RENAME TO get_my_profile_for_current_user;

ALTER FUNCTION public.consume_r2_upload_rate_limit() SET SCHEMA private;
ALTER FUNCTION private.consume_r2_upload_rate_limit()
  RENAME TO consume_r2_upload_rate_limit_for_current_user;

ALTER FUNCTION private.request_r2_image_deletion_unchecked(text)
  RENAME TO request_r2_image_deletion_for_current_user;

REVOKE ALL ON FUNCTION private.get_my_profile_for_current_user()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.get_my_profile_for_current_user()
  TO authenticated;

REVOKE ALL ON FUNCTION private.consume_r2_upload_rate_limit_for_current_user()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.consume_r2_upload_rate_limit_for_current_user()
  TO authenticated;

REVOKE ALL ON FUNCTION private.request_r2_image_deletion_for_current_user(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.request_r2_image_deletion_for_current_user(text)
  TO authenticated;

CREATE FUNCTION public.get_my_profile()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RETURN private.get_my_profile_for_current_user();
END;
$function$;

ALTER FUNCTION public.get_my_profile() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_my_profile()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;

CREATE FUNCTION public.consume_r2_upload_rate_limit()
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RETURN private.consume_r2_upload_rate_limit_for_current_user();
END;
$function$;

ALTER FUNCTION public.consume_r2_upload_rate_limit() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_r2_upload_rate_limit()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_r2_upload_rate_limit() TO authenticated;

CREATE OR REPLACE FUNCTION public.request_r2_image_deletion(p_url text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RETURN private.request_r2_image_deletion_for_current_user(p_url);
END;
$function$;

ALTER FUNCTION public.request_r2_image_deletion(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_r2_image_deletion(text)
  TO authenticated;
