DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('private.handle_new_user()') IS NULL
    OR pg_catalog.to_regprocedure('private.current_profile_id()') IS NULL
    OR pg_catalog.to_regprocedure('private.current_profile_is_active()') IS NULL
    OR pg_catalog.to_regprocedure('private.is_admin()') IS NULL
    OR pg_catalog.to_regprocedure('private.resolve_current_profile()') IS NULL
    OR pg_catalog.to_regprocedure('private.assert_nexa_profile_policy_contract()') IS NULL
    OR pg_catalog.to_regprocedure(
      'public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)'
    ) IS NULL
  THEN
    RAISE EXCEPTION 'The reviewed Auth, policy, and durable R2 migrations are required';
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION private.assert_nexa_profile_function_contract()
    RETURNS void
    LANGUAGE plpgsql
    SET search_path = ''
    AS $function$
    DECLARE
      provisioner_role oid;
      users_sequence text;
      unexpected_acl boolean;
      expected_handle_body text := $expected_handle$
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
$expected_handle$;
      expected_guard_body text := $expected_guard$
    BEGIN
      IF TG_OP = 'INSERT' AND NEW.auth_user_id IS NOT NULL THEN
        IF current_user <> 'nexa_strike_profile_provisioner'
          OR TG_RELID <> 'public.users'::regclass
          OR TG_WHEN <> 'BEFORE'
          OR TG_LEVEL <> 'ROW'
        THEN
          RAISE EXCEPTION 'Only the dedicated Auth profile provisioner may create links'
            USING ERRCODE = '42501';
        END IF;
      ELSIF TG_OP = 'UPDATE'
        AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
        AND NEW.auth_user_id IS NOT NULL
      THEN
        RAISE EXCEPTION 'Existing Auth profile links cannot be reassigned'
          USING ERRCODE = '42501';
      END IF;

      RETURN NEW;
    END;
    $expected_guard$;
      expected_context_body text := $expected_context$
    BEGIN
      IF TG_OP = 'INSERT'
        AND TG_RELID = 'public.users'::regclass
        AND current_user = 'nexa_strike_profile_provisioner'
        AND NEW.auth_user_id IS NOT NULL
      THEN
        PERFORM pg_catalog.set_config(
          'nexastrike.auth_profile_provisioning_uid',
          NEW.auth_user_id::text,
          true
        );
      END IF;

      RETURN NEW;
    END;
    $expected_context$;
      expected_current_profile_body text := $expected_current_profile$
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
$expected_current_profile$;
      expected_active_profile_body text := $expected_active_profile$
  SELECT COALESCE((
    SELECT user_profile.banned IS FALSE
    FROM private.resolve_current_profile() AS resolution
    JOIN public.users AS user_profile
      ON user_profile.id = resolution.profile_id
    WHERE resolution.status = 'resolved'
  ), false);
$expected_active_profile$;
      expected_admin_body text := $expected_admin$
  SELECT COALESCE((
    SELECT user_profile.role = 'admin'
      AND user_profile.banned IS FALSE
    FROM private.resolve_current_profile() AS resolution
    JOIN public.users AS user_profile
      ON user_profile.id = resolution.profile_id
    WHERE resolution.status = 'resolved'
  ), false);
$expected_admin$;
      expected_resolver_body text := $expected_resolver$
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
$expected_resolver$;
      auth_handler record;
      auth_guard record;
      auth_context record;
      current_profile_function record;
      active_profile_function record;
      admin_function record;
      resolver_function record;
      privileged_fields_function record;
      auth_trigger record;
      guard_trigger record;
      context_trigger record;
      privileged_fields_trigger record;
    BEGIN
      SELECT oid
      INTO provisioner_role
      FROM pg_catalog.pg_roles
      WHERE rolname = 'nexa_strike_profile_provisioner';

      IF provisioner_role IS NULL THEN
        RAISE EXCEPTION 'The dedicated Auth provisioner role is missing'
          USING ERRCODE = '55000';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_roles
        WHERE oid = provisioner_role
          AND (
            rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
            OR rolcanlogin OR rolreplication OR rolbypassrls
          )
      ) OR EXISTS (
        SELECT 1
        FROM pg_catalog.pg_auth_members AS membership
        WHERE (membership.roleid = provisioner_role OR membership.member = provisioner_role)
          AND NOT (
            membership.roleid = provisioner_role
            AND membership.member = 'postgres'::regrole
            AND (
              (
                membership.grantor = 'supabase_admin'::regrole
                AND membership.admin_option
                AND NOT membership.inherit_option
                AND NOT membership.set_option
              )
              OR (
                membership.grantor = 'postgres'::regrole
                AND NOT membership.admin_option
                AND NOT membership.inherit_option
                AND membership.set_option
              )
            )
          )
      ) THEN
        RAISE EXCEPTION 'The Auth provisioner must remain isolated from every role'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        provisioner.proowner,
        provisioner.prosrc,
        provisioner.prosecdef,
        provisioner.proconfig,
        provisioner.provolatile,
        provisioner.prorettype,
        provisioner.pronargs,
        language.lanname
      INTO auth_handler
      FROM pg_catalog.pg_proc AS provisioner
      JOIN pg_catalog.pg_language AS language
        ON language.oid = provisioner.prolang
      WHERE provisioner.oid = 'private.handle_new_user()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(auth_handler.proowner)
          NOT IN ('postgres', 'nexa_strike_profile_provisioner')
        OR pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            pg_catalog.btrim(pg_catalog.regexp_replace(
              auth_handler.prosrc, '[[:space:]]+', ' ', 'g'
            )),
            '[(][[:space:]]+', '(', 'g'
          ),
          '[[:space:]]+[)]', ')', 'g'
        ) IS DISTINCT FROM pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            pg_catalog.btrim(pg_catalog.regexp_replace(
              expected_handle_body, '[[:space:]]+', ' ', 'g'
            )),
            '[(][[:space:]]+', '(', 'g'
          ),
          '[[:space:]]+[)]', ')', 'g'
        )
        OR NOT auth_handler.prosecdef
        OR auth_handler.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR auth_handler.provolatile <> 'v'
        OR auth_handler.prorettype <> 'trigger'::regtype
        OR auth_handler.pronargs <> 0
        OR auth_handler.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Auth profile handler body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        guard_function.proowner,
        guard_function.prosrc,
        guard_function.prosecdef,
        guard_function.proconfig,
        guard_function.provolatile,
        guard_function.prorettype,
        guard_function.pronargs,
        language.lanname
      INTO auth_guard
      FROM pg_catalog.pg_proc AS guard_function
      JOIN pg_catalog.pg_language AS language
        ON language.oid = guard_function.prolang
      WHERE guard_function.oid = 'private.guard_auth_user_id_link()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(auth_guard.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          auth_guard.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_guard_body, '[[:space:]]+', ' ', 'g'
        ))
        OR auth_guard.prosecdef
        OR auth_guard.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR auth_guard.provolatile <> 'v'
        OR auth_guard.prorettype <> 'trigger'::regtype
        OR auth_guard.pronargs <> 0
        OR auth_guard.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Auth link guard body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        context_function.proowner,
        context_function.prosrc,
        context_function.prosecdef,
        context_function.proconfig,
        context_function.provolatile,
        context_function.prorettype,
        context_function.pronargs,
        language.lanname
      INTO auth_context
      FROM pg_catalog.pg_proc AS context_function
      JOIN pg_catalog.pg_language AS language
        ON language.oid = context_function.prolang
      WHERE context_function.oid =
        'private.set_auth_profile_provisioning_context()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(auth_context.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          auth_context.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_context_body, '[[:space:]]+', ' ', 'g'
        ))
        OR auth_context.prosecdef
        OR auth_context.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR auth_context.provolatile <> 'v'
        OR auth_context.prorettype <> 'trigger'::regtype
        OR auth_context.pronargs <> 0
        OR auth_context.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Auth provisioning context body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        current_profile.proowner,
        current_profile.prosrc,
        current_profile.prosecdef,
        current_profile.proconfig,
        current_profile.provolatile,
        current_profile.prorettype,
        current_profile.pronargs,
        language.lanname
      INTO current_profile_function
      FROM pg_catalog.pg_proc AS current_profile
      JOIN pg_catalog.pg_language AS language
        ON language.oid = current_profile.prolang
      WHERE current_profile.oid = 'private.current_profile_id()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(current_profile_function.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          current_profile_function.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_current_profile_body, '[[:space:]]+', ' ', 'g'
        ))
        OR NOT current_profile_function.prosecdef
        OR current_profile_function.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR current_profile_function.provolatile <> 's'
        OR current_profile_function.prorettype <> 'integer'::regtype
        OR current_profile_function.pronargs <> 0
        OR current_profile_function.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Current profile resolver body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        active_profile.proowner,
        active_profile.prosrc,
        active_profile.prosecdef,
        active_profile.proconfig,
        active_profile.provolatile,
        active_profile.prorettype,
        active_profile.pronargs,
        language.lanname
      INTO active_profile_function
      FROM pg_catalog.pg_proc AS active_profile
      JOIN pg_catalog.pg_language AS language
        ON language.oid = active_profile.prolang
      WHERE active_profile.oid = 'private.current_profile_is_active()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(active_profile_function.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          active_profile_function.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_active_profile_body, '[[:space:]]+', ' ', 'g'
        ))
        OR NOT active_profile_function.prosecdef
        OR active_profile_function.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR active_profile_function.provolatile <> 's'
        OR active_profile_function.prorettype <> 'boolean'::regtype
        OR active_profile_function.pronargs <> 0
        OR active_profile_function.lanname <> 'sql'
      THEN
        RAISE EXCEPTION 'Active profile contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        administrator.proowner,
        administrator.prosrc,
        administrator.prosecdef,
        administrator.proconfig,
        administrator.provolatile,
        administrator.prorettype,
        administrator.pronargs,
        language.lanname
      INTO admin_function
      FROM pg_catalog.pg_proc AS administrator
      JOIN pg_catalog.pg_language AS language
        ON language.oid = administrator.prolang
      WHERE administrator.oid = 'private.is_admin()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(admin_function.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          admin_function.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_admin_body, '[[:space:]]+', ' ', 'g'
        ))
        OR NOT admin_function.prosecdef
        OR admin_function.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR admin_function.provolatile <> 's'
        OR admin_function.prorettype <> 'boolean'::regtype
        OR admin_function.pronargs <> 0
        OR admin_function.lanname <> 'sql'
      THEN
        RAISE EXCEPTION 'Administrator resolver body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        resolver.proowner,
        resolver.prosrc,
        resolver.prosecdef,
        resolver.proconfig,
        resolver.provolatile,
        resolver.prorettype,
        resolver.pronargs,
        resolver.proretset,
        language.lanname
      INTO resolver_function
      FROM pg_catalog.pg_proc AS resolver
      JOIN pg_catalog.pg_language AS language
        ON language.oid = resolver.prolang
      WHERE resolver.oid = 'private.resolve_current_profile()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(resolver_function.proowner) <> 'postgres'
        OR pg_catalog.btrim(pg_catalog.regexp_replace(
          resolver_function.prosrc, '[[:space:]]+', ' ', 'g'
        )) IS DISTINCT FROM pg_catalog.btrim(pg_catalog.regexp_replace(
          expected_resolver_body, '[[:space:]]+', ' ', 'g'
        ))
        OR NOT resolver_function.prosecdef
        OR resolver_function.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR resolver_function.provolatile <> 's'
        OR resolver_function.prorettype <> 'record'::regtype
        OR resolver_function.pronargs <> 0
        OR NOT resolver_function.proretset
        OR resolver_function.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Transitive profile resolver body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        privileged_guard.proowner,
        privileged_guard.prosrc,
        privileged_guard.prosecdef,
        privileged_guard.proconfig,
        privileged_guard.provolatile,
        privileged_guard.prorettype,
        privileged_guard.pronargs,
        language.lanname
      INTO privileged_fields_function
      FROM pg_catalog.pg_proc AS privileged_guard
      JOIN pg_catalog.pg_language AS language
        ON language.oid = privileged_guard.prolang
      WHERE privileged_guard.oid =
        'private.guard_user_privileged_fields()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(privileged_fields_function.proowner) <> 'postgres'
        OR pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(
            pg_catalog.replace(privileged_fields_function.prosrc, E'\r\n', E'\n'),
            'UTF8'
          )),
          'hex'
        ) <> '55ca7467eacdcaa532034b6f06ca69cf64aada7340f61584bbf862dff74739a7'
        OR privileged_fields_function.prosecdef
        OR privileged_fields_function.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR privileged_fields_function.provolatile <> 'v'
        OR privileged_fields_function.prorettype <> 'trigger'::regtype
        OR privileged_fields_function.pronargs <> 0
        OR privileged_fields_function.lanname <> 'plpgsql'
      THEN
        RAISE EXCEPTION 'Privileged user-field guard body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_proc AS function_info
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(
            function_info.proacl,
            pg_catalog.acldefault('f', function_info.proowner)
          )
        ) AS privilege
        WHERE function_info.oid IN (
          'private.handle_new_user()'::regprocedure,
          'private.current_profile_id()'::regprocedure,
          'private.current_profile_is_active()'::regprocedure,
          'private.is_admin()'::regprocedure,
          'private.resolve_current_profile()'::regprocedure,
          'private.guard_auth_user_id_link()'::regprocedure,
          'private.set_auth_profile_provisioning_context()'::regprocedure,
          'private.guard_user_privileged_fields()'::regprocedure
        )
          AND privilege.grantee = 0::oid
          AND privilege.privilege_type = 'EXECUTE'
      )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.handle_new_user()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.handle_new_user()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.handle_new_user()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.guard_auth_user_id_link()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.guard_auth_user_id_link()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.guard_auth_user_id_link()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.set_auth_profile_provisioning_context()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.set_auth_profile_provisioning_context()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.set_auth_profile_provisioning_context()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.guard_user_privileged_fields()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.guard_user_privileged_fields()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.guard_user_privileged_fields()', 'EXECUTE'
        )
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc AS guarded_function
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(
              guarded_function.proacl,
              pg_catalog.acldefault('f', guarded_function.proowner)
            )
          ) AS privilege
          WHERE guarded_function.oid =
            'private.guard_user_privileged_fields()'::regprocedure
            AND privilege.grantee <> guarded_function.proowner
            AND privilege.privilege_type = 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.is_admin()', 'EXECUTE'
        )
        OR NOT pg_catalog.has_function_privilege(
          'authenticated', 'private.is_admin()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.is_admin()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.current_profile_id()', 'EXECUTE'
        )
        OR NOT pg_catalog.has_function_privilege(
          'authenticated', 'private.current_profile_id()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.current_profile_id()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.current_profile_is_active()', 'EXECUTE'
        )
        OR NOT pg_catalog.has_function_privilege(
          'authenticated', 'private.current_profile_is_active()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.current_profile_is_active()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.resolve_current_profile()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.resolve_current_profile()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.resolve_current_profile()', 'EXECUTE'
        )
      THEN
        RAISE EXCEPTION 'Profile security function privileges have drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        trigger_info.tgenabled,
        trigger_info.tgisinternal,
        trigger_info.tgtype,
        trigger_info.tgfoid,
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
          '[[:space:]"]',
          '',
          'g'
        ) AS normalized_definition
      INTO auth_trigger
      FROM pg_catalog.pg_trigger AS trigger_info
      WHERE trigger_info.tgrelid = 'auth.users'::regclass
        AND trigger_info.tgname = 'on_auth_user_created';

      IF NOT FOUND
        OR auth_trigger.tgenabled <> 'O'
        OR auth_trigger.tgisinternal
        OR auth_trigger.tgtype <> 5
        OR auth_trigger.tgfoid <> 'private.handle_new_user()'::regprocedure
        OR auth_trigger.normalized_definition <>
          'createtriggeron_auth_user_createdafterinsertonauth.usersforeachrowexecutefunctionprivate.handle_new_user()'
      THEN
        RAISE EXCEPTION 'The enabled Auth insert trigger has an unexpected definition'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        trigger_info.tgenabled,
        trigger_info.tgisinternal,
        trigger_info.tgtype,
        trigger_info.tgfoid,
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
          '[[:space:]"]',
          '',
          'g'
        ) AS normalized_definition
      INTO guard_trigger
      FROM pg_catalog.pg_trigger AS trigger_info
      WHERE trigger_info.tgrelid = 'public.users'::regclass
        AND trigger_info.tgname = 'guard_auth_user_id_link';

      IF NOT FOUND
        OR guard_trigger.tgenabled <> 'O'
        OR guard_trigger.tgisinternal
        OR guard_trigger.tgtype <> 23
        OR guard_trigger.tgfoid <> 'private.guard_auth_user_id_link()'::regprocedure
        OR guard_trigger.normalized_definition <>
          'createtriggerguard_auth_user_id_linkbeforeinsertorupdateofauth_user_idonpublic.usersforeachrowexecutefunctionprivate.guard_auth_user_id_link()'
      THEN
        RAISE EXCEPTION 'The enabled Auth link guard trigger has an unexpected definition'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        trigger_info.tgenabled,
        trigger_info.tgisinternal,
        trigger_info.tgtype,
        trigger_info.tgfoid,
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
          '[[:space:]"]',
          '',
          'g'
        ) AS normalized_definition
      INTO context_trigger
      FROM pg_catalog.pg_trigger AS trigger_info
      WHERE trigger_info.tgrelid = 'public.users'::regclass
        AND trigger_info.tgname = 'auth_profile_provisioning_context';

      IF NOT FOUND
        OR context_trigger.tgenabled <> 'O'
        OR context_trigger.tgisinternal
        OR context_trigger.tgtype <> 7
        OR context_trigger.tgfoid <>
          'private.set_auth_profile_provisioning_context()'::regprocedure
        OR context_trigger.normalized_definition <>
          'createtriggerauth_profile_provisioning_contextbeforeinsertonpublic.usersforeachrowexecutefunctionprivate.set_auth_profile_provisioning_context()'
      THEN
        RAISE EXCEPTION 'The enabled Auth provisioning context trigger has an unexpected definition'
          USING ERRCODE = '55000';
      END IF;

      SELECT
        trigger_info.tgenabled,
        trigger_info.tgisinternal,
        trigger_info.tgtype,
        trigger_info.tgfoid,
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
          '[[:space:]"]',
          '',
          'g'
        ) AS normalized_definition
      INTO privileged_fields_trigger
      FROM pg_catalog.pg_trigger AS trigger_info
      WHERE trigger_info.tgrelid = 'public.users'::regclass
        AND trigger_info.tgname = 'zz_secure_users_privileged_fields';

      IF NOT FOUND
        OR privileged_fields_trigger.tgenabled <> 'O'
        OR privileged_fields_trigger.tgisinternal
        OR privileged_fields_trigger.tgtype <> 23
        OR privileged_fields_trigger.tgfoid <>
          'private.guard_user_privileged_fields()'::regprocedure
        OR privileged_fields_trigger.normalized_definition <>
          'createtriggerzz_secure_users_privileged_fieldsbeforeinsertorupdateonpublic.usersforeachrowexecutefunctionprivate.guard_user_privileged_fields()'
      THEN
        RAISE EXCEPTION 'The enabled privileged-field guard trigger has an unexpected definition'
          USING ERRCODE = '55000';
      END IF;

      IF NOT pg_catalog.has_schema_privilege(
          provisioner_role, 'public', 'USAGE'
        )
        OR NOT pg_catalog.has_schema_privilege(
          provisioner_role, 'private', 'USAGE'
        )
        OR pg_catalog.has_schema_privilege(
          provisioner_role, 'public', 'CREATE'
        )
        OR pg_catalog.has_schema_privilege(
          provisioner_role, 'private', 'CREATE'
        )
        OR pg_catalog.has_schema_privilege(
          provisioner_role, 'auth', 'USAGE'
        )
      THEN
        RAISE EXCEPTION 'Auth provisioner schema privileges have drifted'
          USING ERRCODE = '55000';
      END IF;

      users_sequence := pg_catalog.pg_get_serial_sequence('public.users', 'id');
      IF users_sequence IS NULL
        OR NOT pg_catalog.has_sequence_privilege(
          provisioner_role, users_sequence, 'USAGE'
        )
        OR pg_catalog.has_sequence_privilege(
          provisioner_role, users_sequence, 'SELECT'
        )
        OR pg_catalog.has_sequence_privilege(
          provisioner_role, users_sequence, 'UPDATE'
        )
      THEN
        RAISE EXCEPTION 'Auth provisioner sequence privileges have drifted'
          USING ERRCODE = '55000';
      END IF;

      IF pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'SELECT'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'INSERT'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'UPDATE'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'DELETE'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'TRUNCATE'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'REFERENCES'
        )
        OR pg_catalog.has_table_privilege(
          provisioner_role, 'public.users', 'TRIGGER'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'auth_user_id', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'email', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'username', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'role', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'banned', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'ban_reason', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'banned_at', 'INSERT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'id', 'SELECT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'username', 'SELECT'
        )
        OR NOT pg_catalog.has_column_privilege(
          provisioner_role, 'public.users', 'auth_user_id', 'SELECT'
        )
      THEN
        RAISE EXCEPTION 'Auth provisioner table or column privileges have drifted'
          USING ERRCODE = '55000';
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_attribute AS attribute
        CROSS JOIN LATERAL pg_catalog.aclexplode(attribute.attacl) AS privilege
        WHERE attribute.attrelid = 'public.users'::regclass
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND privilege.grantee = provisioner_role
          AND (
            privilege.is_grantable
            OR NOT (
              (
                privilege.privilege_type = 'INSERT'
                AND attribute.attname IN (
                  'auth_user_id', 'email', 'username', 'role',
                  'banned', 'ban_reason', 'banned_at'
                )
              )
              OR (
                privilege.privilege_type = 'SELECT'
                AND attribute.attname IN ('id', 'username', 'auth_user_id')
              )
            )
          )
      )
      INTO unexpected_acl;

      IF unexpected_acl THEN
        RAISE EXCEPTION 'Auth provisioner has unexpected column grants'
          USING ERRCODE = '55000';
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class AS relation
        CROSS JOIN LATERAL pg_catalog.aclexplode(
          COALESCE(
            relation.relacl,
            pg_catalog.acldefault('r', relation.relowner)
          )
        ) AS privilege
        WHERE privilege.grantee = provisioner_role
          AND relation.oid NOT IN (
            'public.users'::regclass,
            users_sequence::regclass
          )
      )
      INTO unexpected_acl;

      IF unexpected_acl
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc AS function_info
          CROSS JOIN LATERAL pg_catalog.aclexplode(
            COALESCE(
              function_info.proacl,
              pg_catalog.acldefault('f', function_info.proowner)
            )
          ) AS privilege
          WHERE privilege.grantee = provisioner_role
            AND function_info.oid <> 'private.handle_new_user()'::regprocedure
        )
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_proc AS function_info
          WHERE function_info.proowner = provisioner_role
            AND function_info.oid <> 'private.handle_new_user()'::regprocedure
        )
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class AS relation
          WHERE relation.relowner = provisioner_role
        )
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.pg_namespace AS namespace
          WHERE namespace.nspowner = provisioner_role
        )
      THEN
        RAISE EXCEPTION 'Auth provisioner has unexpected object privileges or ownership'
          USING ERRCODE = '55000';
      END IF;
    END;
    $function$;
  $definition$;

  PERFORM private.assert_nexa_profile_function_contract();

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS auth_handler_row
    JOIN pg_catalog.pg_roles AS provisioner_role_row
      ON provisioner_role_row.rolname = 'nexa_strike_profile_provisioner'
    WHERE auth_handler_row.oid = 'private.handle_new_user()'::regprocedure
      AND auth_handler_row.proowner <> provisioner_role_row.oid
  ) THEN
    GRANT CREATE ON SCHEMA private TO nexa_strike_profile_provisioner;
    ALTER FUNCTION private.handle_new_user()
      OWNER TO nexa_strike_profile_provisioner;
    REVOKE CREATE ON SCHEMA private FROM nexa_strike_profile_provisioner;
  END IF;

  PERFORM private.assert_nexa_profile_function_contract();

  IF pg_catalog.to_regprocedure('private.assert_nexa_policy_definition_set()') IS NULL THEN
    IF pg_catalog.to_regprocedure('private.assert_nexa_profile_policy_contract()') IS NULL THEN
      RAISE EXCEPTION 'The reviewed RLS policy contract is missing'
        USING ERRCODE = '55000';
    END IF;

    ALTER FUNCTION private.assert_nexa_profile_policy_contract()
      RENAME TO assert_nexa_policy_definition_set;
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION private.assert_nexa_profile_policy_contract()
    RETURNS void
    LANGUAGE plpgsql
    SET search_path = ''
    AS $function$
    DECLARE
      policy_contract record;
    BEGIN
      SELECT
        contract.proowner,
        contract.prosrc,
        contract.prosecdef,
        contract.proconfig,
        contract.provolatile,
        contract.prorettype,
        contract.pronargs,
        language.lanname
      INTO policy_contract
      FROM pg_catalog.pg_proc AS contract
      JOIN pg_catalog.pg_language AS language
        ON language.oid = contract.prolang
      WHERE contract.oid = 'private.assert_nexa_policy_definition_set()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(policy_contract.proowner)
          NOT IN ('postgres', 'supabase_admin')
        OR pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(
              pg_catalog.replace(policy_contract.prosrc, E'\r\n', E'\n'),
              'UTF8'
            )
          ),
          'hex'
        ) <> 'be3439e4a728c5ed3567a474b22f9a363f345db90d0cba1fce9e5713c6e1f73a'
        OR policy_contract.prosecdef
        OR policy_contract.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR policy_contract.provolatile <> 'v'
        OR policy_contract.prorettype <> 'void'::regtype
        OR policy_contract.pronargs <> 0
        OR policy_contract.lanname <> 'plpgsql'
        OR pg_catalog.has_function_privilege(
          'anon', 'private.assert_nexa_policy_definition_set()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.assert_nexa_policy_definition_set()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.assert_nexa_policy_definition_set()', 'EXECUTE'
        )
      THEN
        RAISE EXCEPTION 'The reviewed RLS policy checker body or execution contract has drifted'
          USING ERRCODE = '55000';
      END IF;

      PERFORM private.assert_nexa_policy_definition_set();
      PERFORM private.assert_nexa_profile_function_contract();
    END;
    $function$;
  $definition$;

  ALTER FUNCTION private.assert_nexa_profile_function_contract() OWNER TO postgres;
  ALTER FUNCTION private.assert_nexa_profile_policy_contract() OWNER TO postgres;
  REVOKE ALL ON FUNCTION private.assert_nexa_profile_function_contract()
    FROM PUBLIC, anon, authenticated, service_role;
  REVOKE ALL ON FUNCTION private.assert_nexa_profile_policy_contract()
    FROM PUBLIC, anon, authenticated, service_role;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION public.finish_r2_image_deletion_request(
      p_request_id uuid,
      p_lease_token uuid,
      p_succeeded boolean,
      p_error_code text DEFAULT NULL
    )
    RETURNS text
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = ''
    AS $function$
    DECLARE
      current_request private.r2_image_deletion_requests%ROWTYPE;
      observed_public_url text;
      lease_validation_time timestamptz;
      terminal_failure boolean;
    BEGIN
      IF p_request_id IS NULL OR p_lease_token IS NULL OR p_succeeded IS NULL THEN
        RAISE EXCEPTION 'A request, lease, and result are required'
          USING ERRCODE = '22023';
      END IF;

      IF (p_succeeded AND p_error_code IS NOT NULL)
        OR (NOT p_succeeded AND (
          p_error_code IS NULL
          OR p_error_code !~ '^[a-z0-9_-]{1,64}$'
        ))
      THEN
        RAISE EXCEPTION 'Invalid deletion result'
          USING ERRCODE = '22023';
      END IF;

      SELECT deletion_request.public_url
      INTO observed_public_url
      FROM private.r2_image_deletion_requests AS deletion_request
      WHERE deletion_request.request_id = p_request_id;

      IF NOT FOUND THEN
        RETURN 'lease_lost';
      END IF;

      LOCK TABLE private.r2_image_deletions IN ROW EXCLUSIVE MODE;

      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(observed_public_url, 0)
      );

      SELECT *
      INTO current_request
      FROM private.r2_image_deletion_requests AS deletion_request
      WHERE deletion_request.request_id = p_request_id
      FOR UPDATE;

      IF NOT FOUND
        OR current_request.public_url IS DISTINCT FROM observed_public_url
        OR current_request.status IS DISTINCT FROM 'processing'
        OR current_request.lease_token IS DISTINCT FROM p_lease_token
        OR current_request.lease_until IS NULL
      THEN
        RETURN 'lease_lost';
      END IF;

      lease_validation_time := pg_catalog.clock_timestamp();
      IF current_request.lease_until <= lease_validation_time THEN
        RETURN 'lease_lost';
      END IF;

      IF p_succeeded THEN
        IF private.is_r2_image_referenced(current_request.public_url) THEN
          UPDATE private.r2_image_deletion_requests
          SET
            status = 'failed',
            lease_token = NULL,
            lease_until = NULL,
            last_error_code = 'reference_detected'
          WHERE request_id = p_request_id;
          RETURN 'failed';
        END IF;

        UPDATE private.r2_image_deletion_requests
        SET
          status = 'completed',
          lease_token = NULL,
          lease_until = NULL,
          completed_at = pg_catalog.now(),
          last_error_code = NULL
        WHERE request_id = p_request_id;

        UPDATE private.r2_image_deletions
        SET status = 'completed',
            completed_at = pg_catalog.now()
        WHERE public_url = current_request.public_url
          AND status = 'pending';

        RETURN 'completed';
      END IF;

      terminal_failure := current_request.attempts >= 8
        OR p_error_code IN ('invalid_request_url', 'reference_detected');
      UPDATE private.r2_image_deletion_requests
      SET
        status = CASE WHEN terminal_failure THEN 'failed' ELSE 'pending' END,
        next_attempt_at = CASE
          WHEN terminal_failure THEN next_attempt_at
          ELSE pg_catalog.now() + pg_catalog.make_interval(
            secs => LEAST(
              3600,
              30 * (2 ^ LEAST(current_request.attempts - 1, 7))::integer
            )
          )
        END,
        lease_token = NULL,
        lease_until = NULL,
        completed_at = NULL,
        last_error_code = p_error_code
      WHERE request_id = p_request_id;

      RETURN CASE WHEN terminal_failure THEN 'failed' ELSE 'retry_scheduled' END;
    END;
    $function$;
  $definition$;

  ALTER FUNCTION public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)
    OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.finish_r2_image_deletion_request(
    uuid, uuid, boolean, text
  ) FROM PUBLIC, anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.finish_r2_image_deletion_request(
    uuid, uuid, boolean, text
  ) TO service_role;

  PERFORM private.assert_nexa_profile_policy_contract();

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS finish_function
    WHERE finish_function.oid =
      'public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)'::regprocedure
      AND pg_catalog.strpos(
        pg_catalog.upper(finish_function.prosrc),
        'LOCK TABLE PRIVATE.R2_IMAGE_DELETIONS IN ROW EXCLUSIVE MODE'
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.upper(finish_function.prosrc),
        'LOCK TABLE PRIVATE.R2_IMAGE_DELETIONS IN ROW EXCLUSIVE MODE'
      ) < pg_catalog.strpos(
        pg_catalog.upper(finish_function.prosrc),
        'PG_ADVISORY_XACT_LOCK'
      )
  ) THEN
    RAISE EXCEPTION 'R2 finish must lock the legacy table before the URL advisory lock'
      USING ERRCODE = '55000';
  END IF;
END;
$migration$;
