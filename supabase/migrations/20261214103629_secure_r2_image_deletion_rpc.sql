DROP FUNCTION public.begin_r2_image_deletion(text);

CREATE FUNCTION public.begin_r2_image_deletion(
  p_url text,
  p_user_id uuid,
  p_user_email text,
  p_object_exists boolean
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  deletion_status text;
  profile_count bigint;
  profile_is_admin boolean;
  profile_banned boolean;
BEGIN
  IF p_url IS NULL
    OR octet_length(p_url) > 2048
    OR p_url !~ '^https://images\.nexa-strike\.com/[^?#]+$'
  THEN
    RAISE EXCEPTION 'Invalid public image URL'
      USING ERRCODE = '22023';
  END IF;

  IF p_user_id IS NULL OR p_user_email IS NULL OR p_user_email = '' OR p_object_exists IS NULL THEN
    RAISE EXCEPTION 'A verified user identity is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    count(*),
    COALESCE(bool_or(user_profile.role = 'admin'), false),
    COALESCE(bool_or(COALESCE(user_profile.banned, false)), false)
  INTO profile_count, profile_is_admin, profile_banned
  FROM public.users AS user_profile
  WHERE user_profile.email = p_user_email;

  IF profile_count <> 1 OR profile_banned THEN
    RAISE EXCEPTION 'A permitted user profile is required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT profile_is_admin
    AND p_url !~ (
      '^https://images\.nexa-strike\.com/clips/images/'
      || p_user_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp)$'
    )
  THEN
    RAISE EXCEPTION 'Not authorized to delete this image'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_url, 0));

  SELECT status
  INTO deletion_status
  FROM private.r2_image_deletions
  WHERE public_url = p_url;

  IF FOUND THEN
    RETURN CASE WHEN deletion_status = 'completed' THEN 'completed' ELSE 'pending' END;
  END IF;

  IF EXISTS (SELECT 1 FROM public.maps WHERE image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_in_image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_out_image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.clips WHERE file_path = p_url)
    OR EXISTS (SELECT 1 FROM public.users WHERE profile_picture = p_url)
  THEN
    RETURN 'referenced';
  END IF;

  IF NOT p_object_exists THEN
    RETURN 'missing';
  END IF;

  INSERT INTO private.r2_image_deletions (public_url, status, requested_by)
  VALUES (p_url, 'pending', p_user_id);

  RETURN 'ready';
END;
$function$;

REVOKE ALL ON FUNCTION public.begin_r2_image_deletion(text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_r2_image_deletion(text, uuid, text, boolean)
  TO service_role;;
