DO $preconditions$
DECLARE
  missing_relations text[];
  missing_rls text[];
  missing_functions text[];
  missing_policies text[];
  unexpected_policy_count bigint;
BEGIN
  SELECT pg_catalog.array_agg(required.relation_name)
  INTO missing_relations
  FROM (
    VALUES
      ('public.users'),
      ('public.suggestions'),
      ('public.clips'),
      ('public.comments'),
      ('public.user_achievements')
  ) AS required(relation_name)
  WHERE pg_catalog.to_regclass(required.relation_name) IS NULL;

  IF missing_relations IS NOT NULL THEN
    RAISE EXCEPTION 'Profile consumer migration is missing required application tables';
  END IF;

  SELECT pg_catalog.array_agg(expected.table_name)
  INTO missing_rls
  FROM (
    VALUES
      ('users'),
      ('suggestions'),
      ('clips'),
      ('comments')
  ) AS expected(table_name)
  LEFT JOIN pg_catalog.pg_class AS relation
    ON relation.relnamespace = 'public'::regnamespace
   AND relation.relname = expected.table_name
  WHERE relation.oid IS NULL
    OR NOT relation.relrowsecurity
    OR NOT relation.relforcerowsecurity;

  IF missing_rls IS NOT NULL THEN
    RAISE EXCEPTION 'Profile consumer migration requires enabled and forced RLS';
  END IF;

  SELECT pg_catalog.array_agg(required.function_name)
  INTO missing_functions
  FROM (
    VALUES
      ('private.resolve_current_profile()'),
      ('private.is_admin()'),
      ('private.grant_user_achievement(uuid,text)')
  ) AS required(function_name)
  WHERE pg_catalog.to_regprocedure(required.function_name) IS NULL;

  IF missing_functions IS NOT NULL THEN
    RAISE EXCEPTION 'Profile consumer migration requires the Lot 1 profile and achievement functions';
  END IF;

  WITH expected_policies(table_name, policy_name) AS (
    VALUES
      ('users', 'admins can select all users'),
      ('users', 'users can select own row'),
      ('users', 'insert own user'),
      ('users', 'users can update own row or admin'),
      ('users', 'users can delete own row or admin'),
      ('suggestions', 'public select suggestions'),
      ('suggestions', 'insert own suggestion'),
      ('suggestions', 'update suggestion owner or admin'),
      ('suggestions', 'delete suggestion owner or admin'),
      ('clips', 'public select clips'),
      ('clips', 'insert own clip'),
      ('clips', 'update clip owner or admin'),
      ('clips', 'delete clip owner or admin'),
      ('comments', 'public select comments'),
      ('comments', 'insert own comment'),
      ('comments', 'update comment owner or admin'),
      ('comments', 'delete comment owner or admin')
  )
  SELECT pg_catalog.array_agg(expected.table_name || '.' || expected.policy_name)
  INTO missing_policies
  FROM expected_policies AS expected
  WHERE NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies AS actual
    WHERE actual.schemaname = 'public'
      AND actual.tablename::text = expected.table_name
      AND actual.policyname::text = expected.policy_name
  )
    AND NOT (
      expected.table_name = 'users'
      AND expected.policy_name = 'insert own user'
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.pg_policies AS actual
        WHERE actual.schemaname = 'public'
          AND actual.tablename::text = 'users'
          AND actual.policyname::text = 'insert linked own user'
      )
  );

  IF missing_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Profile consumer migration is missing reviewed policies';
  END IF;

  WITH expected_policies(table_name, policy_name) AS (
    VALUES
      ('users', 'admins can select all users'),
      ('users', 'users can select own row'),
      ('users', 'insert own user'),
      ('users', 'insert linked own user'),
      ('users', 'auth profile provisioner insert'),
      ('users', 'auth profile provisioner select'),
      ('users', 'users can update own row or admin'),
      ('users', 'users can delete own row or admin'),
      ('suggestions', 'public select suggestions'),
      ('suggestions', 'insert own suggestion'),
      ('suggestions', 'update suggestion owner or admin'),
      ('suggestions', 'delete suggestion owner or admin'),
      ('clips', 'public select clips'),
      ('clips', 'insert own clip'),
      ('clips', 'update clip owner or admin'),
      ('clips', 'delete clip owner or admin'),
      ('comments', 'public select comments'),
      ('comments', 'insert own comment'),
      ('comments', 'update comment owner or admin'),
      ('comments', 'delete comment owner or admin')
  )
  SELECT pg_catalog.count(*)
  INTO unexpected_policy_count
  FROM pg_catalog.pg_policies AS actual
  WHERE actual.schemaname = 'public'
    AND actual.tablename IN ('users', 'suggestions', 'clips', 'comments')
    AND NOT EXISTS (
      SELECT 1
      FROM expected_policies AS expected
      WHERE expected.table_name = actual.tablename::text
        AND expected.policy_name = actual.policyname::text
    );

  IF unexpected_policy_count > 0 THEN
    RAISE EXCEPTION 'Profile consumer migration found unreviewed policies on application tables';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS actual_trigger
    WHERE actual_trigger.tgrelid = 'public.users'::regclass
      AND actual_trigger.tgname = 'award_admin_achievement'
      AND actual_trigger.tgenabled = 'O'
      AND NOT actual_trigger.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Profile consumer migration requires the existing admin achievement trigger';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'users'
      AND actual.column_name = 'auth_user_id'
      AND actual.data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'users'
      AND actual.column_name = 'banned'
      AND actual.data_type = 'boolean'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'users'
      AND actual.column_name = 'id'
      AND actual.data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'suggestions'
      AND actual.column_name = 'user_id'
      AND actual.data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'clips'
      AND actual.column_name = 'user_id'
      AND actual.data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'comments'
      AND actual.column_name = 'user_id'
      AND actual.data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'user_achievements'
      AND actual.column_name = 'user_id'
      AND actual.data_type = 'uuid'
  ) THEN
    RAISE EXCEPTION 'Profile and consumer identifier types do not match the reviewed contracts';
  END IF;
END;
$preconditions$;

CREATE OR REPLACE FUNCTION private.current_profile_id()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  resolution record;
BEGIN
  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RETURN NULL;
  END IF;

  RETURN resolution.profile_id;
END;
$function$;

ALTER FUNCTION private.current_profile_id() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.current_profile_id()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.current_profile_id() TO authenticated;

CREATE OR REPLACE FUNCTION private.current_profile_is_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT user_profile.banned IS FALSE
    FROM private.resolve_current_profile() AS resolution
    JOIN public.users AS user_profile
      ON user_profile.id = resolution.profile_id
    WHERE resolution.status = 'resolved'
  ), false);
$function$;

ALTER FUNCTION private.current_profile_is_active() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.current_profile_is_active()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.current_profile_is_active() TO authenticated;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT user_profile.role = 'admin'
      AND user_profile.banned IS FALSE
    FROM private.resolve_current_profile() AS resolution
    JOIN public.users AS user_profile
      ON user_profile.id = resolution.profile_id
    WHERE resolution.status = 'resolved'
  ), false);
$function$;

ALTER FUNCTION private.is_admin() OWNER TO postgres;

ALTER FUNCTION private.guard_user_privileged_fields() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.guard_user_privileged_fields()
  FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY "users can select own row" ON public.users;
CREATE POLICY "users can select own row"
ON public.users FOR SELECT TO authenticated
USING (
  id = (SELECT private.current_profile_id())
  OR (SELECT private.is_admin())
);

DROP POLICY IF EXISTS "insert own user" ON public.users;
DROP POLICY IF EXISTS "insert linked own user" ON public.users;
CREATE POLICY "insert linked own user"
ON public.users FOR INSERT TO authenticated
WITH CHECK (
  auth_user_id = (SELECT auth.uid())
  AND role = 'user'
  AND COALESCE(banned, false) = false
);

DROP POLICY "users can update own row or admin" ON public.users;
CREATE POLICY "users can update own row or admin"
ON public.users FOR UPDATE TO authenticated
USING (
  (
    id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
)
WITH CHECK (
  (
    id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "users can delete own row or admin" ON public.users;
CREATE POLICY "users can delete own row or admin"
ON public.users FOR DELETE TO authenticated
USING (
  (
    id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "insert own suggestion" ON public.suggestions;
CREATE POLICY "insert own suggestion"
ON public.suggestions FOR INSERT TO authenticated
WITH CHECK (
  user_id = (SELECT private.current_profile_id())
  AND status = 'pending'
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "update suggestion owner or admin" ON public.suggestions;
CREATE POLICY "update suggestion owner or admin"
ON public.suggestions FOR UPDATE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
)
WITH CHECK (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "delete suggestion owner or admin" ON public.suggestions;
CREATE POLICY "delete suggestion owner or admin"
ON public.suggestions FOR DELETE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "insert own clip" ON public.clips;
CREATE POLICY "insert own clip"
ON public.clips FOR INSERT TO authenticated
WITH CHECK (
  user_id = (SELECT private.current_profile_id())
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "update clip owner or admin" ON public.clips;
CREATE POLICY "update clip owner or admin"
ON public.clips FOR UPDATE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
)
WITH CHECK (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "delete clip owner or admin" ON public.clips;
CREATE POLICY "delete clip owner or admin"
ON public.clips FOR DELETE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "insert own comment" ON public.comments;
CREATE POLICY "insert own comment"
ON public.comments FOR INSERT TO authenticated
WITH CHECK (
  user_id = (SELECT private.current_profile_id())
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "update comment owner or admin" ON public.comments;
CREATE POLICY "update comment owner or admin"
ON public.comments FOR UPDATE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
)
WITH CHECK (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

DROP POLICY "delete comment owner or admin" ON public.comments;
CREATE POLICY "delete comment owner or admin"
ON public.comments FOR DELETE TO authenticated
USING (
  (
    user_id = (SELECT private.current_profile_id())
    OR (SELECT private.is_admin())
  )
  AND (SELECT private.current_profile_is_active())
);

CREATE OR REPLACE FUNCTION private.award_suggestion_achievement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_auth_user_id uuid;
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    SELECT user_profile.auth_user_id
    INTO target_auth_user_id
    FROM public.users AS user_profile
    WHERE user_profile.id = NEW.user_id;

    IF target_auth_user_id IS NOT NULL THEN
      PERFORM private.grant_user_achievement(target_auth_user_id, 'suggestion');
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.award_admin_achievement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.role = 'admin' AND (
    TG_OP = 'INSERT'
    OR OLD.role IS DISTINCT FROM NEW.role
    OR OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id
  ) AND NEW.auth_user_id IS NOT NULL THEN
    PERFORM private.grant_user_achievement(NEW.auth_user_id, 'admin');
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER award_admin_achievement ON public.users;
CREATE TRIGGER award_admin_achievement
AFTER INSERT OR UPDATE OF role, auth_user_id ON public.users
FOR EACH ROW
EXECUTE FUNCTION private.award_admin_achievement();
