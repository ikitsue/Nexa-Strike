DO $migration_preconditions$
BEGIN
  IF pg_catalog.to_regprocedure('private.resolve_current_profile()') IS NULL
    OR pg_catalog.to_regprocedure('private.can_delete_r2_image(text)') IS NULL
    OR pg_catalog.to_regprocedure('public.consume_r2_upload_rate_limit()') IS NULL
    OR pg_catalog.to_regprocedure('public.request_r2_image_deletion(text)') IS NULL
  THEN
    RAISE EXCEPTION 'Required profile and R2 functions must exist before this migration';
  END IF;
END;
$migration_preconditions$;

CREATE OR REPLACE FUNCTION private.can_delete_r2_image(p_url text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  resolution record;
  current_profile public.users%ROWTYPE;
  authenticated_user_id uuid := auth.uid();
BEGIN
  IF authenticated_user_id IS NULL
    OR p_url IS NULL
    OR octet_length(p_url) > 2048
    OR p_url !~ '^https://images\.nexa-strike\.com/(maps|utility-points|clips|legacy)/[A-Za-z0-9._~%/-]+\.(jpg|jpeg|png|gif|webp)$'
    OR p_url ~* '%(2e|2f|5c|00)'
  THEN
    RETURN false;
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RETURN false;
  END IF;

  SELECT *
  INTO current_profile
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR current_profile.banned IS NOT FALSE THEN
    RETURN false;
  END IF;

  RETURN current_profile.role = 'admin'
    OR p_url ~ (
      '^https://images\.nexa-strike\.com/clips/images/'
      || authenticated_user_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp)$'
    );
END;
$function$;

ALTER FUNCTION private.can_delete_r2_image(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_delete_r2_image(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.consume_r2_upload_rate_limit()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  authenticated_user_id uuid := auth.uid();
  resolution record;
  profile_is_banned boolean;
  current_count integer;
BEGIN
  IF authenticated_user_id IS NULL THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT user_profile.banned IS NOT FALSE
  INTO profile_is_banned
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR profile_is_banned THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.r2_upload_rate_limits AS current_limit (
    user_id,
    window_started_at,
    request_count
  )
  VALUES (authenticated_user_id, pg_catalog.now(), 1)
  ON CONFLICT (user_id) DO UPDATE
  SET
    window_started_at = CASE
      WHEN current_limit.window_started_at <= pg_catalog.now() - INTERVAL '1 hour'
        THEN pg_catalog.now()
      ELSE current_limit.window_started_at
    END,
    request_count = CASE
      WHEN current_limit.window_started_at <= pg_catalog.now() - INTERVAL '1 hour'
        THEN 1
      WHEN current_limit.request_count < 10
        THEN current_limit.request_count + 1
      ELSE 11
    END
  RETURNING request_count INTO current_count;

  RETURN current_count <= 10;
END;
$function$;

ALTER FUNCTION public.consume_r2_upload_rate_limit() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_r2_upload_rate_limit()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_r2_upload_rate_limit() TO authenticated;

ALTER FUNCTION public.request_r2_image_deletion(text) SET SCHEMA private;
ALTER FUNCTION private.request_r2_image_deletion(text)
  RENAME TO request_r2_image_deletion_unchecked;
REVOKE ALL ON FUNCTION private.request_r2_image_deletion_unchecked(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.request_r2_image_deletion(p_url text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  authenticated_user_id uuid := auth.uid();
  resolution record;
  current_profile public.users%ROWTYPE;
BEGIN
  IF authenticated_user_id IS NULL THEN
    RAISE EXCEPTION 'An authenticated user is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RAISE EXCEPTION 'A linked profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO current_profile
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR current_profile.banned IS NOT FALSE THEN
    RAISE EXCEPTION 'A permitted linked profile is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.request_r2_image_deletion_unchecked(p_url);
END;
$function$;

ALTER FUNCTION public.request_r2_image_deletion(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_r2_image_deletion(text) TO authenticated;
