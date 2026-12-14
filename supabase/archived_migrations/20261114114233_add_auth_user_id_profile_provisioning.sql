DO $email_index_preflight$
DECLARE
  duplicate_email_groups bigint;
BEGIN
  LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;

  SELECT pg_catalog.count(*)
  INTO duplicate_email_groups
  FROM (
    SELECT pg_catalog.lower(email)
    FROM public.users
    WHERE email IS NOT NULL
    GROUP BY pg_catalog.lower(email)
    HAVING pg_catalog.count(*) > 1
  ) AS duplicates;

  IF duplicate_email_groups > 0 THEN
    RAISE EXCEPTION
      'Cannot create users_email_lower_key: % normalized email groups must be reconciled first',
      duplicate_email_groups;
  END IF;

  EXECUTE
    'CREATE UNIQUE INDEX users_email_lower_key ON public.users (pg_catalog.lower(email))';
END;
$email_index_preflight$;

ALTER TABLE public.users
  ADD COLUMN auth_user_id uuid,
  ADD CONSTRAINT users_auth_user_id_fkey
    FOREIGN KEY (auth_user_id)
    REFERENCES auth.users (id)
    ON DELETE SET NULL;

CREATE UNIQUE INDEX users_auth_user_id_key
  ON public.users (auth_user_id)
  WHERE auth_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION private.guard_auth_user_id_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin')
    AND (
      (TG_OP = 'INSERT' AND NEW.auth_user_id IS NOT NULL)
      OR (
        TG_OP = 'UPDATE'
        AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
        AND NEW.auth_user_id IS NOT NULL
      )
    )
  THEN
    RAISE EXCEPTION 'Auth profile links can only be changed by trusted database provisioning'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.guard_auth_user_id_link() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_auth_user_id_link()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS guard_auth_user_id_link ON public.users;
CREATE TRIGGER guard_auth_user_id_link
BEFORE INSERT OR UPDATE OF auth_user_id ON public.users
FOR EACH ROW
EXECUTE FUNCTION private.guard_auth_user_id_link();

CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  base_username text;
  candidate_username text;
  username_suffix text;
  username_attempt integer;
  provisioned_profile_id integer;
BEGIN
  IF TG_OP <> 'INSERT'
    OR TG_TABLE_SCHEMA <> 'auth'
    OR TG_TABLE_NAME <> 'users'
    OR TG_WHEN <> 'AFTER'
    OR TG_LEVEL <> 'ROW'
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'Invalid profile provisioning trigger context';
  END IF;

  IF NEW.email IS NULL OR pg_catalog.btrim(NEW.email) = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = '23502',
      MESSAGE = 'Profile provisioning requires an email address';
  END IF;

  base_username := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'username'), ''),
    pg_catalog.split_part(NEW.email, '@', 1)
  );

  BEGIN
    FOR username_attempt IN 0..31 LOOP
      IF username_attempt = 0 THEN
        candidate_username := pg_catalog.left(base_username, 100);
      ELSE
        username_suffix :=
          '_' || pg_catalog.replace(NEW.id::text, '-', '') || '_' || username_attempt::text;
        candidate_username :=
          pg_catalog.left(base_username, 100 - pg_catalog.char_length(username_suffix))
          || username_suffix;
      END IF;

      INSERT INTO public.users (
        auth_user_id,
        email,
        username,
        role,
        banned,
        ban_reason,
        banned_at
      )
      VALUES (
        NEW.id,
        NEW.email,
        candidate_username,
        'user',
        false,
        NULL,
        NULL
      )
      ON CONFLICT (username) DO NOTHING
      RETURNING id INTO provisioned_profile_id;

      EXIT WHEN FOUND;
    END LOOP;

    IF provisioned_profile_id IS NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '23505',
        MESSAGE = 'Could not allocate a unique profile username';
    END IF;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION USING
        ERRCODE = '23505',
        MESSAGE = 'Profile provisioning conflict';
  END;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.handle_new_user() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.handle_new_user()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.handle_new_user();

DROP FUNCTION IF EXISTS public.handle_new_user();