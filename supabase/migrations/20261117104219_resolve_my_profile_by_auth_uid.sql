DO $preconditions$
DECLARE
  missing_columns text[];
  auth_profile_trigger_exists boolean;
  legacy_trigger_exists boolean;
BEGIN
  IF pg_catalog.to_regclass('public.users') IS NULL
    OR pg_catalog.to_regclass('auth.users') IS NULL
  THEN
    RAISE EXCEPTION 'The application users and Supabase Auth schemas are required';
  END IF;

  SELECT pg_catalog.array_agg(required.column_name)
  INTO missing_columns
  FROM (
    VALUES
      ('id'),
      ('email'),
      ('username'),
      ('steam_id'),
      ('profile_picture'),
      ('role'),
      ('banned'),
      ('ban_reason'),
      ('banned_at'),
      ('created_at')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'users'
      AND actual.column_name = required.column_name
  );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'public.users is missing profile columns required by get_my_profile()';
  END IF;

  IF pg_catalog.to_regprocedure('private.handle_new_user()') IS NULL THEN
    RAISE EXCEPTION 'The linked Auth profile provisioner must be installed first';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_info
    WHERE trigger_info.tgrelid = 'auth.users'::regclass
      AND trigger_info.tgname = 'on_auth_user_created'
      AND trigger_info.tgenabled = 'O'
      AND NOT trigger_info.tgisinternal
      AND trigger_info.tgfoid = pg_catalog.to_regprocedure('private.handle_new_user()')
  )
  INTO auth_profile_trigger_exists;

  IF NOT auth_profile_trigger_exists THEN
    RAISE EXCEPTION 'on_auth_user_created must use the linked private profile provisioner';
  END IF;

  IF pg_catalog.to_regprocedure('public.handle_new_user()') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger AS trigger_info
      WHERE trigger_info.tgfoid = pg_catalog.to_regprocedure('public.handle_new_user()')
        AND NOT trigger_info.tgisinternal
    )
    INTO legacy_trigger_exists;

    IF legacy_trigger_exists THEN
      RAISE EXCEPTION 'The legacy profile provisioner is still attached to a trigger';
    END IF;
  END IF;
END;
$preconditions$;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS auth_user_id uuid;

DO $link_constraints$
DECLARE
  auth_user_id_type text;
  foreign_key_definition text;
BEGIN
  SELECT actual.data_type
  INTO auth_user_id_type
  FROM information_schema.columns AS actual
  WHERE actual.table_schema = 'public'
    AND actual.table_name = 'users'
    AND actual.column_name = 'auth_user_id';

  IF auth_user_id_type IS DISTINCT FROM 'uuid' THEN
    RAISE EXCEPTION 'public.users.auth_user_id must be uuid';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_info
    WHERE constraint_info.conrelid = 'public.users'::regclass
      AND constraint_info.conname = 'users_auth_user_id_fkey'
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_auth_user_id_fkey
      FOREIGN KEY (auth_user_id)
      REFERENCES auth.users (id)
      ON DELETE SET NULL;
  ELSE
    SELECT pg_catalog.pg_get_constraintdef(constraint_info.oid)
    INTO foreign_key_definition
    FROM pg_catalog.pg_constraint AS constraint_info
    WHERE constraint_info.conrelid = 'public.users'::regclass
      AND constraint_info.conname = 'users_auth_user_id_fkey';

    IF pg_catalog.regexp_replace(
      pg_catalog.lower(foreign_key_definition),
      '[[:space:]]',
      '',
      'g'
    ) <> 'foreignkey(auth_user_id)referencesauth.users(id)ondeletesetnull'
    THEN
      RAISE EXCEPTION 'users_auth_user_id_fkey has an unexpected definition';
    END IF;
  END IF;
END;
$link_constraints$;

CREATE UNIQUE INDEX IF NOT EXISTS users_auth_user_id_key
  ON public.users (auth_user_id)
  WHERE auth_user_id IS NOT NULL;

DO $auth_user_id_index$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS index_info
    JOIN pg_catalog.pg_class AS index_relation
      ON index_relation.oid = index_info.indexrelid
    WHERE index_info.indrelid = 'public.users'::regclass
      AND index_relation.relname = 'users_auth_user_id_key'
      AND index_info.indisunique
      AND index_info.indnkeyatts = 1
      AND index_info.indnatts = 1
      AND pg_catalog.pg_get_indexdef(index_info.indexrelid, 1, true) = 'auth_user_id'
      AND pg_catalog.regexp_replace(
        pg_catalog.pg_get_expr(index_info.indpred, index_info.indrelid),
        '[[:space:]()]',
        '',
        'g'
      ) = 'auth_user_idISNOTNULL'
  ) THEN
    RAISE EXCEPTION 'users_auth_user_id_key has an unexpected definition';
  END IF;
END;
$auth_user_id_index$;

CREATE OR REPLACE FUNCTION private.resolve_current_profile()
RETURNS TABLE (
  status text,
  profile_id integer,
  reason text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  current_auth_user_id uuid := auth.uid();
  current_auth_email text;
  current_email_verified boolean;
  linked_profile_count bigint;
  linked_profile_id integer;
  email_profile_count bigint;
  email_profile_id integer;
  email_profile_auth_user_id uuid;
BEGIN
  IF current_auth_user_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  SELECT
    auth_user.email,
    auth_user.email_confirmed_at IS NOT NULL
  INTO current_auth_email, current_email_verified
  FROM auth.users AS auth_user
  WHERE auth_user.id = current_auth_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  SELECT
    pg_catalog.count(*),
    pg_catalog.min(user_profile.id)
  INTO linked_profile_count, linked_profile_id
  FROM public.users AS user_profile
  WHERE user_profile.auth_user_id = current_auth_user_id;

  IF linked_profile_count > 1 THEN
    RETURN QUERY SELECT 'identity_conflict'::text, NULL::integer, 'multiple_uid_profiles'::text;
    RETURN;
  END IF;

  IF linked_profile_count = 1 THEN
    IF current_auth_email IS NOT NULL THEN
      SELECT
        pg_catalog.count(*),
        pg_catalog.min(user_profile.id)
      INTO email_profile_count, email_profile_id
      FROM public.users AS user_profile
      WHERE pg_catalog.lower(user_profile.email) = pg_catalog.lower(current_auth_email);

      IF email_profile_count > 1
        OR (
          email_profile_count = 1
          AND email_profile_id <> linked_profile_id
        )
      THEN
        RETURN QUERY SELECT 'identity_conflict'::text, NULL::integer, 'email_profile_conflict'::text;
        RETURN;
      END IF;
    END IF;

    RETURN QUERY SELECT 'resolved'::text, linked_profile_id, NULL::text;
    RETURN;
  END IF;

  IF current_auth_email IS NULL
    OR pg_catalog.btrim(current_auth_email) = ''
    OR NOT COALESCE(current_email_verified, false)
  THEN
    RETURN QUERY SELECT 'reconciliation_required'::text, NULL::integer, 'email_verification_required'::text;
    RETURN;
  END IF;

  SELECT
    pg_catalog.count(*),
    pg_catalog.min(user_profile.id)
  INTO email_profile_count, email_profile_id
  FROM public.users AS user_profile
  WHERE pg_catalog.lower(user_profile.email) = pg_catalog.lower(current_auth_email);

  IF email_profile_count = 0 THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  IF email_profile_count > 1 THEN
    RETURN QUERY SELECT 'identity_conflict'::text, NULL::integer, 'multiple_email_profiles'::text;
    RETURN;
  END IF;

  SELECT user_profile.auth_user_id
  INTO email_profile_auth_user_id
  FROM public.users AS user_profile
  WHERE user_profile.id = email_profile_id;

  IF email_profile_auth_user_id IS NOT NULL
    AND email_profile_auth_user_id <> current_auth_user_id
  THEN
    RETURN QUERY SELECT 'identity_conflict'::text, NULL::integer, 'profile_linked_to_another_auth_user'::text;
    RETURN;
  END IF;

  IF email_profile_auth_user_id = current_auth_user_id THEN
    RETURN QUERY SELECT 'resolved'::text, email_profile_id, NULL::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'reconciliation_required'::text, NULL::integer, 'legacy_profile_unlinked'::text;
END;
$function$;

ALTER FUNCTION private.resolve_current_profile() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.resolve_current_profile()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.resolve_current_profile() TO postgres;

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
    'banned', COALESCE(user_profile.banned, false),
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
