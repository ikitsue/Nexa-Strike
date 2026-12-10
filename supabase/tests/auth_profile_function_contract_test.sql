BEGIN;
SELECT plan(19);

CREATE TEMP TABLE saved_profile_function_definitions (
  function_name text PRIMARY KEY,
  function_definition text NOT NULL
) ON COMMIT DROP;

INSERT INTO saved_profile_function_definitions (function_name, function_definition)
SELECT
  routine.proname,
  pg_catalog.pg_get_functiondef(routine.oid)
FROM pg_catalog.pg_proc AS routine
WHERE routine.oid IN (
  'private.handle_new_user()'::regprocedure,
  'private.current_profile_id()'::regprocedure,
  'private.is_admin()'::regprocedure,
  'private.guard_auth_user_id_link()'::regprocedure,
  'private.set_auth_profile_provisioning_context()'::regprocedure,
  'private.resolve_current_profile()'::regprocedure,
  'private.assert_nexa_policy_definition_set()'::regprocedure
);

SELECT lives_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  'the combined policy and profile-function contract matches'
);

SELECT ok(
  (
    SELECT pg_catalog.pg_get_userbyid(checker.proowner) = 'postgres'
      AND pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(checker.prosrc, 'UTF8')),
        'hex'
      ) = '7464490b6c81bd1288e20a8bc406365a91dd5c07970707747e9ef6a08eccaee1'
      AND NOT checker.prosecdef
      AND checker.proconfig IS NOT DISTINCT FROM ARRAY['search_path=""']::text[]
      AND checker.provolatile = 'v'
      AND checker.prorettype = 'void'::regtype
      AND checker.pronargs = 0
      AND NOT checker.proretset
      AND NOT checker.proisstrict
      AND NOT checker.proleakproof
      AND checker.proparallel = 'u'
      AND checker.prokind = 'f'
      AND checker.procost = 100
      AND checker.prorows = 0
      AND checker.provariadic = 0::oid
      AND checker.prosupport = 0::oid
      AND checker.proargdefaults IS NULL
      AND checker.proargmodes IS NULL
      AND checker.proallargtypes IS NULL
      AND checker.proargnames IS NULL
      AND language.lanname = 'plpgsql'
      AND NOT pg_catalog.has_function_privilege(
        'anon', checker.oid, 'EXECUTE'
      )
      AND NOT pg_catalog.has_function_privilege(
        'authenticated', checker.oid, 'EXECUTE'
      )
      AND NOT pg_catalog.has_function_privilege(
        'service_role', checker.oid, 'EXECUTE'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(
          COALESCE(
            checker.proacl,
            pg_catalog.acldefault('f', checker.proowner)
          )
        ) AS privilege
        WHERE privilege.grantee <> checker.proowner
      )
    FROM pg_catalog.pg_proc AS checker
    JOIN pg_catalog.pg_language AS language
      ON language.oid = checker.prolang
    WHERE checker.oid = 'private.assert_nexa_profile_function_contract()'::regprocedure
  )
  AND (
    SELECT handler.proowner = provisioner.oid
    FROM pg_catalog.pg_proc AS handler
    CROSS JOIN pg_catalog.pg_roles AS provisioner
    WHERE handler.oid = 'private.handle_new_user()'::regprocedure
      AND provisioner.rolname = 'nexa_strike_profile_provisioner'
  ),
  'the strict function checker identity and properties, and handler owner, match'
);

CREATE OR REPLACE FUNCTION private.assert_nexa_policy_definition_set()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $altered$
BEGIN
  RETURN;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered RLS policy checker body blocks the combined contract'
);

DO $restore_policy_checker$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'assert_nexa_policy_definition_set';
  EXECUTE saved_definition;
END;
$restore_policy_checker$;

CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $altered$
BEGIN
  RETURN NEW;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered Auth handler body blocks the combined contract'
);

DO $restore_handler$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'handle_new_user';
  EXECUTE saved_definition;
END;
$restore_handler$;

CREATE OR REPLACE FUNCTION private.set_auth_profile_provisioning_context()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $altered$
BEGIN
  RETURN NEW;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered provisioning-context trigger body blocks the combined contract'
);

DO $restore_context$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'set_auth_profile_provisioning_context';
  EXECUTE saved_definition;
END;
$restore_context$;

CREATE OR REPLACE FUNCTION private.guard_auth_user_id_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $altered$
BEGIN
  RETURN NEW;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered Auth-link guard body blocks the combined contract'
);

DO $restore_guard$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'guard_auth_user_id_link';
  EXECUTE saved_definition;
END;
$restore_guard$;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $altered$
  SELECT true;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered administrator resolver body blocks the combined contract'
);

DO $restore_admin$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'is_admin';
  EXECUTE saved_definition;
END;
$restore_admin$;

CREATE OR REPLACE FUNCTION private.current_profile_id()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $altered$
BEGIN
  RETURN 1;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered current-profile resolver body blocks the combined contract'
);

DO $restore_profile_id$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'current_profile_id';
  EXECUTE saved_definition;
END;
$restore_profile_id$;

CREATE OR REPLACE FUNCTION private.resolve_current_profile()
RETURNS TABLE(status text, profile_id integer, reason text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $altered$
BEGIN
  RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
END;
$altered$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an altered Auth profile resolver body blocks the combined contract'
);

DO $restore_profile_resolver$
DECLARE
  saved_definition text;
BEGIN
  SELECT function_definition
  INTO saved_definition
  FROM pg_temp.saved_profile_function_definitions
  WHERE function_name = 'resolve_current_profile';
  EXECUTE saved_definition;
END;
$restore_profile_resolver$;

ALTER FUNCTION private.is_admin() SECURITY INVOKER;
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a drifted SECURITY DEFINER attribute blocks the combined contract'
);
ALTER FUNCTION private.is_admin() SECURITY DEFINER;

ALTER FUNCTION private.is_admin() SET search_path = public;
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a drifted function search_path blocks the combined contract'
);
ALTER FUNCTION private.is_admin() SET search_path = '';

ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a disabled Auth provisioning trigger blocks the combined contract'
);
ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

CREATE FUNCTION private.nexa_test_extra_auth_insert_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $extra_auth_trigger$
BEGIN
  RETURN NEW;
END;
$extra_auth_trigger$;
CREATE TRIGGER nexa_test_extra_auth_insert_trigger
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.nexa_test_extra_auth_insert_trigger();
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an unexpected Auth INSERT trigger blocks the combined contract'
);
DROP TRIGGER nexa_test_extra_auth_insert_trigger ON auth.users;
DROP FUNCTION private.nexa_test_extra_auth_insert_trigger();

DROP TRIGGER on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER UPDATE ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.handle_new_user();
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a replaced Auth provisioning trigger blocks the combined contract'
);
DROP TRIGGER on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.handle_new_user();

REVOKE EXECUTE ON FUNCTION private.is_admin() FROM authenticated;
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a drifted function grant blocks the combined contract'
);
GRANT EXECUTE ON FUNCTION private.is_admin() TO authenticated;

SELECT lives_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  'restoring approved functions, trigger, and grants restores the contract'
);

SELECT ok(
  NOT pg_catalog.pg_has_role(
    'authenticated',
    'nexa_strike_profile_provisioner',
    'MEMBER'
  )
  AND NOT pg_catalog.pg_has_role(
    'service_role',
    'nexa_strike_profile_provisioner',
    'MEMBER'
  )
  AND NOT pg_catalog.pg_has_role(
    'anon',
    'nexa_strike_profile_provisioner',
    'MEMBER'
  )
  AND NOT pg_catalog.has_function_privilege(
    'authenticated',
    'private.handle_new_user()',
    'EXECUTE'
  ),
  'API roles have no membership path to the provisioning role'
);

GRANT CREATE ON SCHEMA private TO nexa_strike_profile_provisioner;
CREATE FUNCTION private.nexa_test_alternate_provisioner_path(p_auth_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $alternate$
BEGIN
  INSERT INTO public.users (
    auth_user_id, email, username, role, banned, ban_reason, banned_at
  )
  VALUES (
    p_auth_user_id,
    'test@example.invalid',
    'nexa_test_alternate_provisioner_path',
    'user',
    false,
    NULL,
    NULL
  );
END;
$alternate$;
ALTER FUNCTION private.nexa_test_alternate_provisioner_path(uuid)
  OWNER TO nexa_strike_profile_provisioner;
REVOKE ALL ON FUNCTION private.nexa_test_alternate_provisioner_path(uuid) FROM PUBLIC;
REVOKE CREATE ON SCHEMA private FROM nexa_strike_profile_provisioner;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an additional SECURITY DEFINER function owned by the provisioner blocks the contract'
);

DROP FUNCTION private.nexa_test_alternate_provisioner_path(uuid);
SELECT lives_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  'removing the alternate provisioner path restores the contract'
);

SELECT * FROM finish();
ROLLBACK;
