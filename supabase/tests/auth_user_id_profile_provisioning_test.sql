BEGIN;
SELECT plan(36);
\ir fixtures/jwt_claim_compatibility.sql

CREATE TEMP TABLE auth_profile_test_context ON COMMIT DROP AS
SELECT
  pg_catalog.gen_random_uuid() AS instance_id,
  pg_catalog.gen_random_uuid() AS success_id,
  pg_catalog.gen_random_uuid() AS exact_conflict_id,
  pg_catalog.gen_random_uuid() AS case_conflict_id,
  pg_catalog.gen_random_uuid() AS username_conflict_id,
  pg_catalog.gen_random_uuid() AS missing_email_id,
  pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') AS token;

GRANT SELECT (success_id, token)
  ON TABLE auth_profile_test_context
  TO authenticated;

SELECT ok(
  (SELECT prosecdef
   FROM pg_catalog.pg_proc
   WHERE oid = 'private.handle_new_user()'::regprocedure),
  'profile provisioner is SECURITY DEFINER'
);
SELECT is(
  (
    SELECT pg_catalog.pg_get_userbyid(proowner)
    FROM pg_catalog.pg_proc
    WHERE oid = 'private.handle_new_user()'::regprocedure
  ),
  'nexa_strike_profile_provisioner',
  'profile provisioner is owned by the isolated provisioning role'
);
SELECT ok(
  NOT pg_catalog.pg_has_role('authenticated', 'nexa_strike_profile_provisioner', 'MEMBER')
  AND NOT pg_catalog.pg_has_role('service_role', 'nexa_strike_profile_provisioner', 'MEMBER')
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = 'nexa_strike_profile_provisioner'
      AND (rolcanlogin OR rolsuper OR rolbypassrls OR rolinherit)
  ),
  'the provisioning role is non-login, non-inheriting, and unavailable to API roles'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS provisioner_function
    WHERE provisioner_function.proowner =
      'nexa_strike_profile_provisioner'::regrole
      AND provisioner_function.oid <> 'private.handle_new_user()'::regprocedure
  )
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS provisioner_object
    WHERE provisioner_object.relowner =
      'nexa_strike_profile_provisioner'::regrole
  ),
  'the isolated role owns no alternate routines or relations'
);
SELECT ok(
  (SELECT proconfig @> ARRAY['search_path=""']::text[]
   FROM pg_catalog.pg_proc
   WHERE oid = 'private.handle_new_user()'::regprocedure),
  'profile provisioner uses an empty search_path'
);
SELECT ok(
  EXISTS (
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
      AND index_info.indpred IS NOT NULL
      AND pg_catalog.regexp_replace(
        pg_catalog.pg_get_expr(index_info.indpred, index_info.indrelid),
        '[[:space:]()]',
        '',
        'g'
      ) = 'auth_user_idISNOTNULL'
  ),
  'auth_user_id has a unique index on that column with the exact IS NOT NULL predicate'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS index_info
    JOIN pg_catalog.pg_class AS index_relation
      ON index_relation.oid = index_info.indexrelid
    WHERE index_info.indrelid = 'public.users'::regclass
      AND index_relation.relname = 'users_email_lower_key'
      AND index_info.indisunique
      AND index_info.indnkeyatts = 1
      AND index_info.indnatts = 1
      AND index_info.indpred IS NULL
      AND pg_catalog.regexp_replace(
        pg_catalog.pg_get_indexdef(index_info.indexrelid, 1, true),
        '[[:space:]"]',
        '',
        'g'
      ) ~* '^[(]?(pg_catalog[.])?lower[(][(]?email[)]?(::(pg_catalog[.])?text)?[)][)]?$'
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS index_info
    JOIN pg_catalog.pg_class AS index_relation
      ON index_relation.oid = index_info.indexrelid
    WHERE index_info.indrelid = 'public.users'::regclass
      AND index_relation.relname = 'users_email_key'
      AND index_info.indisunique
      AND pg_catalog.pg_get_indexdef(index_info.indexrelid, 1, true) = 'email'
  ),
  'case-insensitive email uniqueness supplements the exact email constraint'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS provisioner
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(
        provisioner.proacl,
        pg_catalog.acldefault('f', provisioner.proowner)
      )
    ) AS acl
    WHERE provisioner.oid = 'private.handle_new_user()'::regprocedure
      AND acl.grantee = 0::oid
      AND acl.privilege_type = 'EXECUTE'
  ),
  'PUBLIC has no EXECUTE privilege on the profile provisioner'
);
SELECT ok(
  NOT has_function_privilege('anon', 'private.handle_new_user()', 'EXECUTE'),
  'anon cannot execute the profile provisioner'
);
SELECT ok(
  NOT has_function_privilege('authenticated', 'private.handle_new_user()', 'EXECUTE'),
  'authenticated cannot execute the profile provisioner'
);
SELECT ok(
  NOT has_function_privilege('service_role', 'private.handle_new_user()', 'EXECUTE'),
  'service_role cannot execute the profile provisioner'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'auth.users'::regclass
      AND tgname = 'on_auth_user_created'
      AND tgfoid = 'private.handle_new_user()'::regprocedure
      AND tgenabled = 'O'
  ),
  'enabled auth insert trigger calls the UUID provisioner'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS guard_trigger
    WHERE guard_trigger.tgrelid = 'public.users'::regclass
      AND guard_trigger.tgname = 'guard_auth_user_id_link'
      AND guard_trigger.tgfoid = 'private.guard_auth_user_id_link()'::regprocedure
      AND guard_trigger.tgenabled = 'O'
      AND NOT guard_trigger.tgisinternal
      AND guard_trigger.tgtype = 23
      AND pg_catalog.regexp_replace(
        pg_catalog.lower(pg_catalog.pg_get_triggerdef(guard_trigger.oid)),
        '[[:space:]"]',
        '',
        'g'
      ) = 'createtriggerguard_auth_user_id_linkbeforeinsertorupdateofauth_user_idonpublic.usersforeachrowexecutefunctionprivate.guard_auth_user_id_link()'
  ),
  'the UUID link guard runs before inserts and auth_user_id updates'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('auth.users'::regclass::oid, 'award_account_achievement'),
        ('public.users'::regclass::oid, 'award_admin_achievement'),
        ('public.users'::regclass::oid, 'auth_profile_provisioning_context'),
        ('public.users'::regclass::oid, 'guard_users_r2_profile_picture_reference'),
        ('public.users'::regclass::oid, 'zz_secure_users_privileged_fields')
    ) AS required_triggers(relation_oid, trigger_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger AS actual_trigger
      WHERE actual_trigger.tgrelid = required_triggers.relation_oid
        AND actual_trigger.tgname = required_triggers.trigger_name
        AND actual_trigger.tgenabled = 'O'
        AND NOT actual_trigger.tgisinternal
    )
  ),
  'required existing protection triggers remain enabled'
);
SELECT ok(
  pg_catalog.to_regprocedure('public.handle_new_user()') IS NULL,
  'the legacy public profile provisioner is absent'
);

INSERT INTO public.users (email, username, role)
SELECT
  pg_catalog.format('legacy-exact-%s@example.invalid', token),
  pg_catalog.format('legacy_exact_%s', token),
  'user'
FROM auth_profile_test_context;
INSERT INTO public.users (email, username, role)
SELECT
  pg_catalog.format('legacy-case-%s@example.invalid', token),
  pg_catalog.format('legacy_case_%s', token),
  'user'
FROM auth_profile_test_context;
INSERT INTO public.users (email, username, role)
SELECT
  pg_catalog.format('legacy-username-%s@example.invalid', token),
  pg_catalog.format('reserved_%s', token),
  'user'
FROM auth_profile_test_context;

INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
SELECT
  context.success_id,
  context.instance_id,
  'authenticated',
  'authenticated',
  pg_catalog.format('provisioned-%s@example.invalid', context.token),
  '',
  pg_catalog.now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  pg_catalog.jsonb_build_object(
    'username', pg_catalog.format('uuid_linked_%s', context.token),
    'role', 'admin',
    'banned', true,
    'ban_reason', 'forged'
  ),
  pg_catalog.now(),
  pg_catalog.now()
FROM auth_profile_test_context AS context;

SELECT is(
  (
    SELECT profile.auth_user_id::text
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('provisioned-%s@example.invalid', context.token)
  ),
  (SELECT success_id::text FROM auth_profile_test_context),
  'profile is linked to the Auth UUID'
);

CREATE FUNCTION public.test_alternate_definer_auth_profile_link(
  p_user_id uuid,
  p_token text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.users (email, username, auth_user_id)
  VALUES (
    'alternate-definer-' || p_token || '@example.invalid',
    'alternate_definer_' || p_token,
    p_user_id
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.test_alternate_definer_auth_profile_link(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.test_alternate_definer_auth_profile_link(uuid, text)
  TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  pg_catalog.jsonb_build_object(
    'sub', (SELECT success_id::text FROM auth_profile_test_context),
    'role', 'authenticated'
  )::text,
  true
);
SELECT throws_ok(
  pg_catalog.format(
    'SELECT public.test_alternate_definer_auth_profile_link(%L, %L)',
    (SELECT success_id FROM auth_profile_test_context),
    (SELECT token FROM auth_profile_test_context)
  ),
  '42501',
  'Only the dedicated Auth profile provisioner may create links',
  'an alternate postgres-owned SECURITY DEFINER cannot create a profile link'
);
RESET ROLE;

SELECT is(
  (
    SELECT profile.role::text
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('provisioned-%s@example.invalid', context.token)
  ),
  'user',
  'untrusted metadata cannot assign a privileged role'
);
SELECT ok(
  (
    SELECT profile.banned IS FALSE
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('provisioned-%s@example.invalid', context.token)
  ),
  'new profile is not banned'
);
SELECT ok(
  (
    SELECT profile.ban_reason IS NULL AND profile.banned_at IS NULL
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('provisioned-%s@example.invalid', context.token)
  ),
  'new profile has no ban details'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.user_achievements AS achievement
    JOIN auth_profile_test_context AS context
      ON achievement.user_id = context.success_id
    WHERE achievement.achievement_id = 'account'
  ),
  1::bigint,
  'the existing account achievement trigger still runs'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.user_achievements AS achievement
    JOIN auth_profile_test_context AS context
      ON achievement.user_id = context.success_id
    WHERE achievement.achievement_id = 'admin'
  ),
  0::bigint,
  'a normal provisioned profile receives no admin achievement'
);

SELECT throws_ok(
  $test$
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    SELECT
      context.exact_conflict_id,
      context.instance_id,
      'authenticated',
      'authenticated',
      pg_catalog.format('legacy-exact-%s@example.invalid', context.token),
      '',
      '{"provider":"email"}'::jsonb,
      '{"username":"exact_conflict"}'::jsonb,
      pg_catalog.now(),
      pg_catalog.now()
    FROM auth_profile_test_context AS context
  $test$,
  '23505',
  'Profile provisioning conflict',
  'exact email conflict fails without exposing the address'
);
SELECT is(
  (
    SELECT count(*)
    FROM auth.users AS auth_user
    JOIN auth_profile_test_context AS context
      ON auth_user.id = context.exact_conflict_id
  ),
  0::bigint,
  'exact email conflict rolls back the Auth row'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('legacy-exact-%s@example.invalid', context.token)
      AND profile.username = pg_catalog.format('legacy_exact_%s', context.token)
      AND profile.role = 'user'
      AND profile.auth_user_id IS NULL
  ),
  'exact email conflict does not link or modify the existing profile'
);

SELECT throws_ok(
  $test$
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    SELECT
      context.case_conflict_id,
      context.instance_id,
      'authenticated',
      'authenticated',
      pg_catalog.upper(pg_catalog.format('legacy-case-%s@example.invalid', context.token)),
      '',
      '{"provider":"email"}'::jsonb,
      '{"username":"case_conflict"}'::jsonb,
      pg_catalog.now(),
      pg_catalog.now()
    FROM auth_profile_test_context AS context
  $test$,
  '23505',
  'Profile provisioning conflict',
  'case-insensitive email conflict fails'
);
SELECT is(
  (
    SELECT count(*)
    FROM auth.users AS auth_user
    JOIN auth_profile_test_context AS context
      ON auth_user.id = context.case_conflict_id
  ),
  0::bigint,
  'case-insensitive email conflict rolls back the Auth row'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('legacy-case-%s@example.invalid', context.token)
      AND profile.username = pg_catalog.format('legacy_case_%s', context.token)
      AND profile.role = 'user'
      AND profile.auth_user_id IS NULL
  ),
  'case-insensitive email conflict leaves the existing profile unchanged and unlinked'
);

INSERT INTO auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
SELECT
  context.username_conflict_id,
  context.instance_id,
  'authenticated',
  'authenticated',
  pg_catalog.format('username-conflict-%s@example.invalid', context.token),
  '',
  '{"provider":"email"}'::jsonb,
  pg_catalog.jsonb_build_object(
    'username',
    pg_catalog.format('reserved_%s', context.token)
  ),
  pg_catalog.now(),
  pg_catalog.now()
FROM auth_profile_test_context AS context;
SELECT is(
  (
    SELECT profile.username::text
    FROM public.users AS profile
    JOIN auth_profile_test_context AS context
      ON profile.auth_user_id = context.username_conflict_id
  ),
  (
    SELECT pg_catalog.left(
      pg_catalog.format('reserved_%s', context.token),
      100 - pg_catalog.char_length(
        '_' || pg_catalog.replace(context.username_conflict_id::text, '-', '') || '_1'
      )
    )
      || '_' || pg_catalog.replace(context.username_conflict_id::text, '-', '') || '_1'
    FROM auth_profile_test_context AS context
  ),
  'a username collision receives a unique UUID-suffixed fallback'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('legacy-username-%s@example.invalid', context.token)
      AND profile.username = pg_catalog.format('reserved_%s', context.token)
      AND profile.role = 'user'
      AND profile.auth_user_id IS NULL
  )
  AND EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    CROSS JOIN auth_profile_test_context AS context
    WHERE auth_user.id = context.username_conflict_id
  ),
  'username collision leaves the existing profile unchanged and provisions the new Auth user'
);
DELETE FROM auth.users
WHERE id = (SELECT username_conflict_id FROM auth_profile_test_context);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('username-conflict-%s@example.invalid', context.token)
      AND profile.auth_user_id IS NULL
  ),
  'deleting the provisioned Auth user preserves its fallback-named profile'
);

SELECT throws_ok(
  $test$
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    SELECT
      context.missing_email_id,
      context.instance_id,
      'authenticated',
      'authenticated',
      NULL,
      '',
      '{"provider":"email"}'::jsonb,
      '{"username":"missing_email"}'::jsonb,
      pg_catalog.now(),
      pg_catalog.now()
    FROM auth_profile_test_context AS context
  $test$,
  '23502',
  'Profile provisioning requires an email address',
  'missing email fails explicitly'
);
SELECT is(
  (
    SELECT count(*)
    FROM auth.users AS auth_user
    JOIN auth_profile_test_context AS context
      ON auth_user.id IN (
        context.exact_conflict_id,
        context.case_conflict_id,
        context.missing_email_id
      )
  ),
  0::bigint,
  'all rejected signups leave no Auth rows'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.user_achievements AS achievement
    JOIN auth_profile_test_context AS context
      ON achievement.user_id IN (
        context.exact_conflict_id,
        context.case_conflict_id,
        context.missing_email_id
      )
  ),
  0::bigint,
  'failed signups roll back earlier Auth trigger effects'
);

DELETE FROM auth.users
WHERE id = (SELECT success_id FROM auth_profile_test_context);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users AS profile
    CROSS JOIN auth_profile_test_context AS context
    WHERE profile.email = pg_catalog.format('provisioned-%s@example.invalid', context.token)
      AND profile.username = pg_catalog.format('uuid_linked_%s', context.token)
      AND profile.auth_user_id IS NULL
      AND profile.role = 'user'
  ),
  'Auth deletion preserves the profile and sets auth_user_id to NULL'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    JOIN auth_profile_test_context AS context
      ON auth_user.id = context.success_id
  ),
  'the Auth row is deleted'
);

SELECT * FROM finish();
ROLLBACK;
