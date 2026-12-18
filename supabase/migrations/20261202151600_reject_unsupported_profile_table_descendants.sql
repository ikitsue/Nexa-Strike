DO $profile_table_descendants$
BEGIN
  IF pg_catalog.to_regprocedure(
       'private.assert_nexa_profile_policy_contract()'
     ) IS NULL
    OR pg_catalog.to_regprocedure(
       'private.assert_nexa_profile_function_contract()'
     ) IS NULL
    OR pg_catalog.to_regprocedure(
       'private.assert_nexa_policy_definition_set()'
     ) IS NULL
  THEN
    RAISE EXCEPTION 'The reviewed profile-policy contract must be installed first'
      USING ERRCODE = '55000';
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION private.assert_nexa_profile_policy_contract()
    RETURNS void
    LANGUAGE plpgsql
    VOLATILE
    SECURITY INVOKER
    SET search_path = ''
    AS $function$
    DECLARE
      policy_contract record;
      has_partitioned_root boolean;
      has_descendant boolean;
      has_unexpected_auth_insert_trigger boolean;
    BEGIN
      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = 'public'
          AND relation.relname IN (
            'users',
            'maps',
            'utility_points',
            'suggestions',
            'clips',
            'comments'
          )
          AND relation.relkind = 'p'
      )
      INTO has_partitioned_root;

      IF has_partitioned_root THEN
        RAISE EXCEPTION 'Partitioned profile and content tables are not supported by the policy contract'
          USING ERRCODE = '55000';
      END IF;

      WITH RECURSIVE protected_roots(root_oid) AS (
        SELECT relation.oid
        FROM pg_catalog.pg_class AS relation
        JOIN pg_catalog.pg_namespace AS namespace
          ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = 'public'
          AND relation.relname IN (
            'users',
            'maps',
            'utility_points',
            'suggestions',
            'clips',
            'comments'
          )
      ),
      descendants(relation_oid) AS (
        SELECT inheritance.inhrelid
        FROM pg_catalog.pg_inherits AS inheritance
        JOIN protected_roots AS root
          ON root.root_oid = inheritance.inhparent
        UNION
        SELECT inheritance.inhrelid
        FROM pg_catalog.pg_inherits AS inheritance
        JOIN descendants AS parent
          ON parent.relation_oid = inheritance.inhparent
      )
      SELECT EXISTS (SELECT 1 FROM descendants)
      INTO has_descendant;

      IF has_descendant THEN
        RAISE EXCEPTION 'Relations inheriting from protected profile or content tables are not supported'
          USING ERRCODE = '55000';
      END IF;

      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger AS trigger_info
        WHERE trigger_info.tgrelid = 'auth.users'::regclass
          AND NOT trigger_info.tgisinternal
          AND (trigger_info.tgtype & 4) <> 0
          AND trigger_info.tgname <> 'on_auth_user_created'
          AND NOT (
            trigger_info.tgname = 'award_account_achievement'
            AND trigger_info.tgfoid = 'private.award_account_achievement()'::regprocedure
            AND trigger_info.tgtype = 5
            AND trigger_info.tgenabled = 'O'
            AND trigger_info.tgqual IS NULL
          )
      )
      INTO has_unexpected_auth_insert_trigger;

      IF has_unexpected_auth_insert_trigger THEN
        RAISE EXCEPTION 'Unexpected user-defined INSERT trigger exists on auth.users'
          USING ERRCODE = '55000';
      END IF;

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
      WHERE contract.oid =
        'private.assert_nexa_policy_definition_set()'::regprocedure;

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

  ALTER FUNCTION private.assert_nexa_profile_policy_contract()
    OWNER TO postgres;
  REVOKE ALL ON FUNCTION private.assert_nexa_profile_policy_contract()
    FROM PUBLIC, anon, authenticated, service_role;

  PERFORM private.assert_nexa_profile_policy_contract();
END;
$profile_table_descendants$;
