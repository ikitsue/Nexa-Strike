CREATE OR REPLACE FUNCTION public.get_my_profile()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  resolution record;
  resolved_profile jsonb;
BEGIN
  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', resolution.status,
      'reason', resolution.reason,
      'profile', NULL
    );
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'id', user_profile.id,
    'email', user_profile.email,
    'username', user_profile.username,
    'steam_id', user_profile.steam_id,
    'profile_picture', user_profile.profile_picture,
    'role', user_profile.role,
    'banned', COALESCE(user_profile.banned, true),
    'ban_reason', user_profile.ban_reason,
    'banned_at', user_profile.banned_at,
    'created_at', user_profile.created_at
  )
  INTO resolved_profile
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'identity_conflict',
      'reason', 'resolved_profile_missing',
      'profile', NULL
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'resolved',
    'reason', NULL,
    'profile', resolved_profile
  );
END;
$function$;

ALTER FUNCTION public.get_my_profile() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.get_my_profile()
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;
