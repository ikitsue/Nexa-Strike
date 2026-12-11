BEGIN;
SELECT plan(113);
\ir fixtures/jwt_claim_compatibility.sql

INSERT INTO public.users (email, username, role)
VALUES
  ('legacy-lot2@example.invalid', 'legacy_lot2_admin', 'admin'),
  ('conflict-lot2@example.invalid', 'conflict_lot2_profile', 'user');
SELECT set_config(
  'nexastrike.lot2_legacy_profile_id',
  (SELECT id::text FROM public.users WHERE email = 'legacy-lot2@example.invalid'),
  true
);
SELECT set_config(
  'nexastrike.lot2_conflict_profile_id',
  (SELECT id::text FROM public.users WHERE email = 'conflict-lot2@example.invalid'),
  true
);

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
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-normal@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_normal"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-admin@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_admin"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '33333333-3333-4333-8333-333333333333',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-banned@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_banned"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-absent@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_absent"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '55555555-5555-4555-8555-555555555555',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-conflict-start@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_conflict_admin"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '66666666-6666-4666-8666-666666666666',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-legacy-start@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_legacy"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '77777777-7777-4777-8777-777777777777',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'lot2-null-banned@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"lot2_null_banned"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  );

UPDATE public.users
SET role = 'admin'
WHERE auth_user_id IN (
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '55555555-5555-4555-8555-555555555555',
  '77777777-7777-4777-8777-777777777777'
);
UPDATE public.users
SET banned = true,
    ban_reason = 'test',
    banned_at = pg_catalog.now()
WHERE auth_user_id = '33333333-3333-4333-8333-333333333333';
UPDATE public.users
SET banned = NULL
WHERE auth_user_id = '77777777-7777-4777-8777-777777777777';

DELETE FROM public.users
WHERE auth_user_id IN (
  '44444444-4444-4444-8444-444444444444',
  '66666666-6666-4666-8666-666666666666'
);

UPDATE auth.users
SET email = 'legacy-lot2@example.invalid'
WHERE id = '66666666-6666-4666-8666-666666666666';
UPDATE auth.users
SET email = 'conflict-lot2@example.invalid'
WHERE id = '55555555-5555-4555-8555-555555555555';

INSERT INTO public.maps (name)
VALUES ('Lot 2 auth identity test map');
SELECT set_config(
  'nexastrike.lot2_map_id',
  (SELECT id::text FROM public.maps WHERE name = 'Lot 2 auth identity test map'),
  true
);
SELECT set_config(
  'nexastrike.lot2_normal_profile_id',
  (
    SELECT id::text
    FROM public.users
    WHERE auth_user_id = '11111111-1111-4111-8111-111111111111'
  ),
  true
);
SELECT set_config(
  'nexastrike.lot2_admin_profile_id',
  (
    SELECT id::text
    FROM public.users
    WHERE auth_user_id = '22222222-2222-4222-8222-222222222222'
  ),
  true
);
SELECT set_config(
  'nexastrike.lot2_null_banned_profile_id',
  (
    SELECT id::text
    FROM public.users
    WHERE auth_user_id = '77777777-7777-4777-8777-777777777777'
  ),
  true
);

INSERT INTO public.suggestions (title, description, user_id, status)
VALUES
  (
    'Lot 2 normal suggestion',
    'Owner fixture',
    current_setting('nexastrike.lot2_normal_profile_id')::integer,
    'pending'
  ),
  (
    'Lot 2 admin suggestion',
    'Admin fixture',
    current_setting('nexastrike.lot2_admin_profile_id')::integer,
    'pending'
  ),
  (
    'Lot 2 NULL-banned suggestion',
    'NULL-ban trigger fixture',
    current_setting('nexastrike.lot2_null_banned_profile_id')::integer,
    'pending'
  );
SELECT set_config(
  'nexastrike.lot2_normal_suggestion_id',
  (SELECT id::text FROM public.suggestions WHERE title = 'Lot 2 normal suggestion'),
  true
);
SELECT set_config(
  'nexastrike.lot2_admin_suggestion_id',
  (SELECT id::text FROM public.suggestions WHERE title = 'Lot 2 admin suggestion'),
  true
);
SELECT set_config(
  'nexastrike.lot2_null_banned_suggestion_id',
  (SELECT id::text FROM public.suggestions WHERE title = 'Lot 2 NULL-banned suggestion'),
  true
);

INSERT INTO public.clips (title, user_id, file_path)
VALUES
  (
    'Lot 2 normal clip',
    current_setting('nexastrike.lot2_normal_profile_id')::integer,
    'lot2-test/normal.mp4'
  ),
  (
    'Lot 2 admin clip',
    current_setting('nexastrike.lot2_admin_profile_id')::integer,
    'lot2-test/admin.mp4'
  ),
  (
    'Lot 2 NULL-banned clip',
    current_setting('nexastrike.lot2_null_banned_profile_id')::integer,
    'lot2-test/null-banned.mp4'
  );
SELECT set_config(
  'nexastrike.lot2_normal_clip_id',
  (SELECT id::text FROM public.clips WHERE title = 'Lot 2 normal clip'),
  true
);
SELECT set_config(
  'nexastrike.lot2_admin_clip_id',
  (SELECT id::text FROM public.clips WHERE title = 'Lot 2 admin clip'),
  true
);
SELECT set_config(
  'nexastrike.lot2_null_banned_clip_id',
  (SELECT id::text FROM public.clips WHERE title = 'Lot 2 NULL-banned clip'),
  true
);

INSERT INTO public.comments (clip_id, user_id, content)
VALUES
  (
    current_setting('nexastrike.lot2_normal_clip_id')::integer,
    current_setting('nexastrike.lot2_normal_profile_id')::integer,
    'Normal owner comment'
  ),
  (
    current_setting('nexastrike.lot2_admin_clip_id')::integer,
    current_setting('nexastrike.lot2_admin_profile_id')::integer,
    'Admin owner comment'
  ),
  (
    current_setting('nexastrike.lot2_null_banned_clip_id')::integer,
    current_setting('nexastrike.lot2_null_banned_profile_id')::integer,
    'NULL-banned owner comment'
  );
SELECT set_config(
  'nexastrike.lot2_normal_comment_id',
  (
    SELECT id::text
    FROM public.comments
    WHERE content = 'Normal owner comment'
  ),
  true
);
SELECT set_config(
  'nexastrike.lot2_admin_comment_id',
  (
    SELECT id::text
    FROM public.comments
    WHERE content = 'Admin owner comment'
  ),
  true
);
SELECT set_config(
  'nexastrike.lot2_null_banned_comment_id',
  (
    SELECT id::text
    FROM public.comments
    WHERE content = 'NULL-banned owner comment'
  ),
  true
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

SELECT is(
  (
    SELECT pronargs::integer
    FROM pg_catalog.pg_proc
    WHERE oid = 'private.current_profile_id()'::regprocedure
  ),
  0,
  'current profile ID helper accepts no target identity'
);
SELECT ok(
  has_function_privilege('authenticated', 'private.current_profile_id()', 'EXECUTE'),
  'authenticated role can execute the narrowly scoped RLS helper'
);
SELECT ok(
  NOT has_function_privilege('anon', 'private.current_profile_id()', 'EXECUTE'),
  'anonymous role cannot execute the RLS helper'
);
SELECT ok(
  NOT has_function_privilege('service_role', 'private.current_profile_id()', 'EXECUTE'),
  'service_role has no added execute grant on the RLS helper'
);
SELECT ok(
  has_function_privilege('authenticated', 'private.current_profile_is_active()', 'EXECUTE'),
  'authenticated role can execute the active-profile helper'
);
SELECT ok(
  NOT has_function_privilege('anon', 'private.current_profile_is_active()', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'private.current_profile_is_active()', 'EXECUTE'),
  'only authenticated users can execute the active-profile helper'
);
SELECT ok(
  (
    SELECT NOT write_guard.prosecdef
      AND write_guard.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(write_guard.proowner) = 'postgres'
    FROM pg_catalog.pg_proc AS write_guard
    WHERE write_guard.oid = 'private.reject_banned_user_content_writes()'::regprocedure
  )
  AND NOT has_function_privilege(
    'authenticated', 'private.reject_banned_user_content_writes()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon', 'private.reject_banned_user_content_writes()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'service_role', 'private.reject_banned_user_content_writes()', 'EXECUTE'
  )
  AND (
    SELECT count(*) = 3
      AND count(DISTINCT write_trigger.tgrelid) = 3
      AND pg_catalog.bool_and(
        write_trigger.tgenabled = 'O'
        AND NOT write_trigger.tgisinternal
        -- pg_trigger.tgtype bits: ROW=1, BEFORE=2, INSERT=4, DELETE=8, UPDATE=16.
        AND (write_trigger.tgtype::integer & 1) = 1
        AND (write_trigger.tgtype::integer & 2) = 2
        AND (write_trigger.tgtype::integer & 4) = 4
        AND (write_trigger.tgtype::integer & 8) = 8
        AND (write_trigger.tgtype::integer & 16) = 16
      )
    FROM pg_catalog.pg_trigger AS write_trigger
    WHERE write_trigger.tgrelid IN (
        'public.suggestions'::regclass,
        'public.clips'::regclass,
        'public.comments'::regclass
      )
      AND write_trigger.tgfoid =
        'private.reject_banned_user_content_writes()'::regprocedure
  ),
  'content write guard is invoker-only and attached to all protected tables'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS profile_helper
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(
        profile_helper.proacl,
        pg_catalog.acldefault('f', profile_helper.proowner)
      )
    ) AS acl
    WHERE profile_helper.oid = 'private.current_profile_is_active()'::regprocedure
      AND acl.grantee = 0::oid
      AND acl.privilege_type = 'EXECUTE'
  ),
  'PUBLIC has no EXECUTE privilege on the active-profile helper'
);
SELECT ok(
  (
    SELECT profile_helper.prosecdef
      AND profile_helper.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(profile_helper.proowner) = 'postgres'
    FROM pg_catalog.pg_proc AS profile_helper
    WHERE profile_helper.oid = 'private.current_profile_is_active()'::regprocedure
  ),
  'active-profile helper is postgres-owned with SECURITY DEFINER and an empty search_path'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS profile_helper
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(
        profile_helper.proacl,
        pg_catalog.acldefault('f', profile_helper.proowner)
      )
    ) AS acl
    WHERE profile_helper.oid = 'private.current_profile_id()'::regprocedure
      AND acl.grantee = 0::oid
      AND acl.privilege_type = 'EXECUTE'
  ),
  'PUBLIC has no EXECUTE privilege on the RLS helper'
);
SELECT ok(
  (
    SELECT profile_helper.prosecdef
      AND profile_helper.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(profile_helper.proowner) = 'postgres'
    FROM pg_catalog.pg_proc AS profile_helper
    WHERE profile_helper.oid = 'private.current_profile_id()'::regprocedure
  ),
  'RLS helper is a postgres-owned SECURITY DEFINER with an empty search_path'
);
SELECT ok(
  NOT has_column_privilege('authenticated', 'public.users', 'auth_user_id', 'SELECT'),
  'profile linkage remains hidden from authenticated table reads'
);
SELECT ok(
  NOT has_column_privilege('authenticated', 'public.users', 'auth_user_id', 'INSERT')
  AND NOT has_column_privilege('authenticated', 'public.users', 'auth_user_id', 'UPDATE')
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS actual_trigger
    WHERE actual_trigger.tgrelid = 'public.users'::regclass
      AND actual_trigger.tgname = 'guard_auth_user_id_link'
      AND actual_trigger.tgenabled = 'O'
      AND actual_trigger.tgfoid = 'private.guard_auth_user_id_link()'::regprocedure
  ),
  'only trusted provisioning can assign a non-null Auth profile link'
);
RESET ROLE;
GRANT DELETE ON TABLE public.users TO authenticated;
GRANT INSERT (auth_user_id), UPDATE (auth_user_id)
  ON public.users TO authenticated;
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.users SET auth_user_id = %L WHERE id = %s',
    '77777777-7777-4777-8777-777777777777',
    current_setting('nexastrike.lot2_normal_profile_id')
  ),
  '42501',
  'Existing Auth profile links cannot be reassigned',
  'a direct authenticated update cannot reassign an Auth UUID'
);
SELECT throws_ok(
  $test$
    INSERT INTO public.users (email, username, auth_user_id)
    VALUES (
      'forged-link@example.invalid',
      'forged_link_profile',
      auth.uid()
    )
  $test$,
  '42501',
  'Only the dedicated Auth profile provisioner may create links',
  'an authenticated insert cannot assign its UUID to a second profile'
);
RESET ROLE;
REVOKE INSERT (auth_user_id), UPDATE (auth_user_id)
  ON public.users FROM authenticated;
SET LOCAL ROLE authenticated;
SELECT is(
  public.get_my_profile() ->> 'status',
  'resolved',
  'linked Auth identity resolves its profile'
);
SELECT is(
  private.current_profile_id()::text,
  current_setting('nexastrike.lot2_normal_profile_id'),
  'RLS helper returns the numeric business profile ID'
);
SELECT ok(
  private.current_profile_is_active(),
  'a linked unbanned profile is active for content mutations'
);
SELECT ok(NOT private.is_admin(), 'a linked non-admin is not an administrator');
SELECT throws_ok(
  $test$
    UPDATE public.users
    SET role = 'admin'
    WHERE id = current_setting('nexastrike.lot2_normal_profile_id')::integer
  $test$,
  '42501',
  NULL,
  'an active user cannot promote their own profile to administrator'
);
SELECT ok(
  (
    SELECT NOT role_guard.prosecdef
      AND role_guard.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(role_guard.proowner) = 'postgres'
    FROM pg_catalog.pg_proc AS role_guard
    WHERE role_guard.oid = 'private.guard_profile_role_changes()'::regprocedure
  )
  AND NOT has_function_privilege(
    'authenticated', 'private.guard_profile_role_changes()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon', 'private.guard_profile_role_changes()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'service_role', 'private.guard_profile_role_changes()', 'EXECUTE'
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS role_guard
    WHERE role_guard.tgrelid = 'public.users'::regclass
      AND role_guard.tgname = 'guard_profile_role_changes'
      AND role_guard.tgfoid = 'private.guard_profile_role_changes()'::regprocedure
      AND role_guard.tgenabled = 'O'
      AND pg_catalog.pg_get_triggerdef(role_guard.oid)
        LIKE '%BEFORE UPDATE OF role%'
  ),
  'role guard is invoker-only, not directly executable, and attached to role updates'
);
RESET ROLE;
CREATE FUNCTION private.test_profile_role_update_as_definer(p_profile_id integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  UPDATE public.users
  SET role = 'admin'
  WHERE id = p_profile_id;
END;
$function$;
REVOKE ALL ON FUNCTION private.test_profile_role_update_as_definer(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.test_profile_role_update_as_definer(integer)
  TO authenticated;
ALTER TABLE public.users DISABLE TRIGGER zz_secure_users_privileged_fields;
SET LOCAL ROLE authenticated;
SELECT throws_ok(
  pg_catalog.format(
    'SELECT private.test_profile_role_update_as_definer(%s)',
    current_setting('nexastrike.lot2_normal_profile_id')
  ),
  '42501',
  NULL,
  'a SECURITY DEFINER wrapper cannot promote an authenticated caller'
);
RESET ROLE;
ALTER TABLE public.users ENABLE TRIGGER zz_secure_users_privileged_fields;
DROP FUNCTION private.test_profile_role_update_as_definer(integer);
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT count(*) FROM public.users),
  1::bigint,
  'a linked user can select only their own profile'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = private.current_profile_id()
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  1::bigint,
  'an active profile can still update its own user row'
);
SELECT is(
  (
    SELECT user_id::text
    FROM public.suggestions
    WHERE id::text = current_setting('nexastrike.lot2_normal_suggestion_id')
  ),
  current_setting('nexastrike.lot2_normal_profile_id'),
  'suggestion ownership continues to use the integer profile ID'
);
SELECT lives_ok(
  $test$
    INSERT INTO public.suggestions (title, description, user_id)
    VALUES (
      'Lot 2 suggestion created by owner',
      'Uses the resolved profile',
      (SELECT private.current_profile_id())
    )
  $test$,
  'a linked user can create a suggestion using the resolved profile ID'
);
SELECT throws_ok(
  pg_catalog.format(
    'INSERT INTO public.suggestions (title, description, user_id) VALUES (%L, %L, %s)',
    'Lot 2 forged suggestion',
    'Foreign profile ID',
    current_setting('nexastrike.lot2_admin_profile_id')
  ),
  '42501',
  NULL,
  'a user cannot create a suggestion for a client-supplied foreign profile ID'
);
SELECT lives_ok(
  pg_catalog.format(
    'UPDATE public.suggestions SET title = %L WHERE id = %s',
    'Lot 2 normal suggestion edited',
    current_setting('nexastrike.lot2_normal_suggestion_id')
  ),
  'a suggestion owner can edit their own row'
);
SELECT lives_ok(
  pg_catalog.format(
    'DELETE FROM public.suggestions WHERE id = %s',
    current_setting('nexastrike.lot2_normal_suggestion_id')
  ),
  'a suggestion owner can delete their own row'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.suggestions
    WHERE id::text = current_setting('nexastrike.lot2_normal_suggestion_id')
  ),
  0::bigint,
  'owner deletion removes only the owned suggestion'
);
UPDATE public.suggestions
SET title = 'Lot 2 unauthorized edit'
WHERE id::text = current_setting('nexastrike.lot2_admin_suggestion_id');
SELECT is(
  (
    SELECT title
    FROM public.suggestions
    WHERE id::text = current_setting('nexastrike.lot2_admin_suggestion_id')
  ),
  'Lot 2 admin suggestion',
  'a non-owner cannot edit another profile suggestion'
);
DELETE FROM public.suggestions
WHERE id::text = current_setting('nexastrike.lot2_admin_suggestion_id');
SELECT is(
  (
    SELECT count(*)
    FROM public.suggestions
    WHERE id::text = current_setting('nexastrike.lot2_admin_suggestion_id')
  ),
  1::bigint,
  'a non-owner cannot delete another profile suggestion'
);
SELECT lives_ok(
  pg_catalog.format(
    'UPDATE public.clips SET title = %L WHERE id = %s',
    'Lot 2 normal clip edited',
    current_setting('nexastrike.lot2_normal_clip_id')
  ),
  'a clip owner can edit their own row'
);
UPDATE public.clips
SET title = 'Lot 2 unauthorized clip edit'
WHERE id::text = current_setting('nexastrike.lot2_admin_clip_id');
SELECT is(
  (
    SELECT title
    FROM public.clips
    WHERE id::text = current_setting('nexastrike.lot2_admin_clip_id')
  ),
  'Lot 2 admin clip',
  'a non-owner cannot edit another profile clip'
);
SELECT lives_ok(
  $test$
    INSERT INTO public.clips (title, user_id, file_path)
    VALUES (
      'Lot 2 clip created by owner',
      (SELECT private.current_profile_id()),
      'lot2-test/created.mp4'
    )
  $test$,
  'a linked user can create a clip using the resolved profile ID'
);
SELECT throws_ok(
  pg_catalog.format(
    'INSERT INTO public.clips (title, user_id, file_path) VALUES (%L, %s, %L)',
    'Lot 2 forged clip',
    current_setting('nexastrike.lot2_admin_profile_id'),
    'lot2-test/forged.mp4'
  ),
  '42501',
  NULL,
  'a user cannot create a clip for a client-supplied foreign profile ID'
);
SELECT lives_ok(
  pg_catalog.format(
    'UPDATE public.comments SET content = %L WHERE id = %s',
    'Lot 2 normal comment edited',
    current_setting('nexastrike.lot2_normal_comment_id')
  ),
  'a comment owner can edit their own row'
);
UPDATE public.comments
SET content = 'Lot 2 unauthorized comment edit'
WHERE id::text = current_setting('nexastrike.lot2_admin_comment_id');
SELECT is(
  (
    SELECT content
    FROM public.comments
    WHERE id::text = current_setting('nexastrike.lot2_admin_comment_id')
  ),
  'Admin owner comment',
  'a non-owner cannot edit another profile comment'
);
SELECT lives_ok(
  pg_catalog.format(
    'INSERT INTO public.comments (clip_id, user_id, content) VALUES (%s, %s, %L)',
    current_setting('nexastrike.lot2_normal_clip_id'),
    current_setting('nexastrike.lot2_normal_profile_id'),
    'Lot 2 comment created by owner'
  ),
  'a linked user can create a comment with the resolved profile ID'
);
SELECT throws_ok(
  pg_catalog.format(
    'INSERT INTO public.comments (clip_id, user_id, content) VALUES (%s, %s, %L)',
    current_setting('nexastrike.lot2_normal_clip_id'),
    current_setting('nexastrike.lot2_admin_profile_id'),
    'Lot 2 forged comment'
  ),
  '42501',
  NULL,
  'a user cannot create a comment for a client-supplied foreign profile ID'
);
SELECT lives_ok(
  pg_catalog.format(
    'DELETE FROM public.comments WHERE id = %s',
    current_setting('nexastrike.lot2_normal_comment_id')
  ),
  'a comment owner can delete their own row'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.comments
    WHERE id::text = current_setting('nexastrike.lot2_normal_comment_id')
  ),
  0::bigint,
  'owner deletion removes their comment'
);
DELETE FROM public.comments
WHERE id::text = current_setting('nexastrike.lot2_admin_comment_id');
SELECT is(
  (
    SELECT count(*)
    FROM public.comments
    WHERE id::text = current_setting('nexastrike.lot2_admin_comment_id')
  ),
  1::bigint,
  'a non-owner cannot delete another profile comment'
);
SELECT lives_ok(
  pg_catalog.format(
    'DELETE FROM public.clips WHERE id = %s',
    current_setting('nexastrike.lot2_normal_clip_id')
  ),
  'a clip owner can delete their own row'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.clips
    WHERE id::text = current_setting('nexastrike.lot2_normal_clip_id')
  ),
  0::bigint,
  'owner deletion removes their clip'
);
DELETE FROM public.clips
WHERE id::text = current_setting('nexastrike.lot2_admin_clip_id');
SELECT is(
  (
    SELECT count(*)
    FROM public.clips
    WHERE id::text = current_setting('nexastrike.lot2_admin_clip_id')
  ),
  1::bigint,
  'a non-owner cannot delete another profile clip'
);
SELECT is(
  (
    SELECT user_id::text
    FROM public.user_achievements
    WHERE achievement_id = 'suggestion'
      AND user_id = '11111111-1111-4111-8111-111111111111'
  ),
  '11111111-1111-4111-8111-111111111111',
  'suggestion achievement trigger uses the linked Auth UUID'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.user_achievements
    WHERE user_id = auth.uid()
  ),
  2::bigint,
  'a user reads their Auth UUID achievements, independent of profile ID'
);
SELECT throws_ok(
  $test$
    INSERT INTO public.user_achievements (user_id, achievement_id)
    VALUES ('22222222-2222-4222-8222-222222222222', 'explorer')
  $test$,
  '42501',
  NULL,
  'a user cannot unlock an achievement for another Auth UUID'
);
SELECT throws_ok(
  $$INSERT INTO public.maps (name) VALUES ('Lot 2 non-admin map')$$,
  '42501',
  NULL,
  'a linked non-admin cannot create a map'
);
SELECT throws_ok(
  pg_catalog.format(
    'INSERT INTO public.utility_points (name, map_id) VALUES (%L, %s)',
    'Lot 2 non-admin utility point',
    current_setting('nexastrike.lot2_map_id')
  ),
  '42501',
  NULL,
  'a linked non-admin cannot create a utility point'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
SELECT ok(private.is_admin(), 'a correctly linked administrator is recognized without an email claim');
SELECT is(
  (
    SELECT user_id::text
    FROM public.user_achievements
    WHERE user_id = '22222222-2222-4222-8222-222222222222'
      AND achievement_id = 'admin'
  ),
  '22222222-2222-4222-8222-222222222222',
  'admin achievement trigger uses auth_user_id, not profile ID or email'
);
SELECT lives_ok(
  $$INSERT INTO public.maps (name) VALUES ('Lot 2 admin map')$$,
  'a linked administrator can create a map'
);
SELECT lives_ok(
  pg_catalog.format(
    'INSERT INTO public.utility_points (name, map_id) VALUES (%L, %s)',
    'Lot 2 admin utility point',
    current_setting('nexastrike.lot2_map_id')
  ),
  'a linked administrator can create a utility point'
);
SELECT lives_ok(
  pg_catalog.format(
    'UPDATE public.suggestions SET status = %L WHERE id = %s',
    'approved',
    current_setting('nexastrike.lot2_admin_suggestion_id')
  ),
  'a linked administrator can moderate suggestions'
);

RESET ROLE;
SELECT set_config(
  'nexastrike.lot2_banned_profile_id',
  (
    SELECT id::text
    FROM public.users
    WHERE auth_user_id = '33333333-3333-4333-8333-333333333333'
  ),
  true
);
INSERT INTO public.suggestions (title, description, user_id, status)
VALUES (
  'Lot 2 banned suggestion',
  'Banned owner fixture',
  (
    SELECT id
    FROM public.users
    WHERE auth_user_id = '33333333-3333-4333-8333-333333333333'
  ),
  'pending'
);
SELECT set_config(
  'nexastrike.lot2_banned_suggestion_id',
  (SELECT id::text FROM public.suggestions WHERE title = 'Lot 2 banned suggestion'),
  true
);

INSERT INTO public.clips (title, user_id, file_path)
VALUES (
  'Lot 2 banned clip',
  (
    SELECT id
    FROM public.users
    WHERE auth_user_id = '33333333-3333-4333-8333-333333333333'
  ),
  'lot2-test/banned.mp4'
);
SELECT set_config(
  'nexastrike.lot2_banned_clip_id',
  (SELECT id::text FROM public.clips WHERE title = 'Lot 2 banned clip'),
  true
);

INSERT INTO public.comments (clip_id, user_id, content)
VALUES (
  current_setting('nexastrike.lot2_banned_clip_id')::integer,
  (
    SELECT id
    FROM public.users
    WHERE auth_user_id = '33333333-3333-4333-8333-333333333333'
  ),
  'Banned owner comment'
);
SELECT set_config(
  'nexastrike.lot2_banned_comment_id',
  (
    SELECT id::text
    FROM public.comments
    WHERE content = 'Banned owner comment'
  ),
  true
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
SELECT ok(NOT private.is_admin(), 'a banned administrator is not authorized');
SELECT ok(
  NOT private.current_profile_is_active(),
  'a banned profile is inactive for content mutations'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = current_setting('nexastrike.lot2_banned_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  0::bigint,
  'a banned profile cannot update its own user row'
);
SELECT is(
  (
    WITH deleted_profile AS (
      DELETE FROM public.users
      WHERE id = current_setting('nexastrike.lot2_banned_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_profile
  ),
  0::bigint,
  'a banned profile cannot delete its own user row'
);
SELECT throws_ok(
  $$INSERT INTO public.maps (name) VALUES ('Lot 2 banned map')$$,
  '42501',
  NULL,
  'a banned administrator cannot create maps'
);
SELECT throws_ok(
  $$
    INSERT INTO public.suggestions (title, description, user_id, status)
    VALUES (
      'Lot 2 rejected banned suggestion',
      'Should be rejected',
      current_setting('nexastrike.lot2_banned_profile_id')::integer,
      'pending'
    )
  $$,
  '42501',
  NULL,
  'a banned user cannot create suggestions'
);
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.suggestions SET title = %L WHERE id = %s',
    'Lot 2 rejected suggestion update',
    current_setting('nexastrike.lot2_banned_suggestion_id')
  ),
  '42501',
  NULL,
  'a banned user cannot update suggestions'
);
SELECT throws_ok(
  pg_catalog.format(
    'DELETE FROM public.suggestions WHERE id = %s',
    current_setting('nexastrike.lot2_banned_suggestion_id')
  ),
  '42501',
  NULL,
  'a banned user cannot delete suggestions'
);
SELECT throws_ok(
  $$
    INSERT INTO public.clips (title, user_id, file_path)
    VALUES (
      'Lot 2 rejected banned clip',
      current_setting('nexastrike.lot2_banned_profile_id')::integer,
      'lot2-test/rejected.mp4'
    )
  $$,
  '42501',
  NULL,
  'a banned user cannot create clips'
);
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.clips SET title = %L WHERE id = %s',
    'Lot 2 rejected clip update',
    current_setting('nexastrike.lot2_banned_clip_id')
  ),
  '42501',
  NULL,
  'a banned user cannot update clips'
);
SELECT throws_ok(
  pg_catalog.format(
    'DELETE FROM public.clips WHERE id = %s',
    current_setting('nexastrike.lot2_banned_clip_id')
  ),
  '42501',
  NULL,
  'a banned user cannot delete clips'
);
SELECT throws_ok(
  $$
    INSERT INTO public.comments (clip_id, user_id, content)
    VALUES (
      current_setting('nexastrike.lot2_banned_clip_id')::integer,
      current_setting('nexastrike.lot2_banned_profile_id')::integer,
      'Rejected banned comment'
    )
  $$,
  '42501',
  NULL,
  'a banned user cannot create comments'
);
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.comments SET content = %L WHERE id = %s',
    'Rejected banned comment update',
    current_setting('nexastrike.lot2_banned_comment_id')
  ),
  '42501',
  NULL,
  'a banned user cannot update comments'
);
SELECT throws_ok(
  pg_catalog.format(
    'DELETE FROM public.comments WHERE id = %s',
    current_setting('nexastrike.lot2_banned_comment_id')
  ),
  '42501',
  NULL,
  'a banned user cannot delete comments'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"77777777-7777-4777-8777-777777777777","role":"authenticated"}';
SELECT ok(
  NOT private.current_profile_is_active(),
  'a profile with a NULL ban state is inactive'
);
SELECT ok(
  NOT private.is_admin(),
  'an administrator with a NULL ban state is not authorized'
);
SELECT throws_ok(
  $$INSERT INTO public.maps (name) VALUES ('Lot 2 NULL-banned map')$$,
  '42501',
  NULL,
  'an administrator with a NULL ban state cannot create maps'
);
SELECT throws_ok(
  $test$
    INSERT INTO public.suggestions (title, description, user_id)
    VALUES (
      'Lot 2 rejected NULL-banned suggestion',
      'Must fail closed',
      private.current_profile_id()
    )
  $test$,
  '42501',
  NULL,
  'a NULL-banned user cannot create suggestions'
);
SELECT is(
  (
    WITH updated_suggestion AS (
      UPDATE public.suggestions
      SET title = 'Lot 2 rejected NULL-banned suggestion update'
      WHERE id = current_setting('nexastrike.lot2_null_banned_suggestion_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_suggestion
  ),
  0::bigint,
  'a NULL-banned user cannot update suggestions'
);
SELECT is(
  (
    SELECT title::text
    FROM public.suggestions
    WHERE id = current_setting('nexastrike.lot2_null_banned_suggestion_id')::integer
  ),
  'Lot 2 NULL-banned suggestion'::text,
  'a NULL-banned suggestion remains unchanged after a blocked update'
);
SELECT is(
  (
    WITH deleted_suggestion AS (
      DELETE FROM public.suggestions
      WHERE id = current_setting('nexastrike.lot2_null_banned_suggestion_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_suggestion
  ),
  0::bigint,
  'a NULL-banned user cannot delete suggestions'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.suggestions
    WHERE id = current_setting('nexastrike.lot2_null_banned_suggestion_id')::integer
  ),
  1::bigint,
  'a NULL-banned suggestion remains after a blocked delete'
);
SELECT throws_ok(
  $test$
    INSERT INTO public.clips (title, user_id, file_path)
    VALUES (
      'Lot 2 rejected NULL-banned clip',
      private.current_profile_id(),
      'lot2-test/rejected-null-banned.mp4'
    )
  $test$,
  '42501',
  NULL,
  'a NULL-banned user cannot create clips'
);
SELECT is(
  (
    WITH updated_clip AS (
      UPDATE public.clips
      SET title = 'Lot 2 rejected NULL-banned clip update'
      WHERE id = current_setting('nexastrike.lot2_null_banned_clip_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_clip
  ),
  0::bigint,
  'a NULL-banned user cannot update clips'
);
SELECT is(
  (
    SELECT title::text
    FROM public.clips
    WHERE id = current_setting('nexastrike.lot2_null_banned_clip_id')::integer
  ),
  'Lot 2 NULL-banned clip'::text,
  'a NULL-banned clip remains unchanged after a blocked update'
);
SELECT is(
  (
    WITH deleted_clip AS (
      DELETE FROM public.clips
      WHERE id = current_setting('nexastrike.lot2_null_banned_clip_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_clip
  ),
  0::bigint,
  'a NULL-banned user cannot delete clips'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.clips
    WHERE id = current_setting('nexastrike.lot2_null_banned_clip_id')::integer
  ),
  1::bigint,
  'a NULL-banned clip remains after a blocked delete'
);
SELECT throws_ok(
  $test$
    INSERT INTO public.comments (clip_id, user_id, content)
    VALUES (
      current_setting('nexastrike.lot2_null_banned_clip_id')::integer,
      private.current_profile_id(),
      'Rejected NULL-banned comment'
    )
  $test$,
  '42501',
  NULL,
  'a NULL-banned user cannot create comments'
);
SELECT is(
  (
    WITH updated_comment AS (
      UPDATE public.comments
      SET content = 'Rejected NULL-banned comment update'
      WHERE id = current_setting('nexastrike.lot2_null_banned_comment_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_comment
  ),
  0::bigint,
  'a NULL-banned user cannot update comments'
);
SELECT is(
  (
    SELECT content::text
    FROM public.comments
    WHERE id = current_setting('nexastrike.lot2_null_banned_comment_id')::integer
  ),
  'NULL-banned owner comment'::text,
  'a NULL-banned comment remains unchanged after a blocked update'
);
SELECT is(
  (
    WITH deleted_comment AS (
      DELETE FROM public.comments
      WHERE id = current_setting('nexastrike.lot2_null_banned_comment_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_comment
  ),
  0::bigint,
  'a NULL-banned user cannot delete comments'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.comments
    WHERE id = current_setting('nexastrike.lot2_null_banned_comment_id')::integer
  ),
  1::bigint,
  'a NULL-banned comment remains after a blocked delete'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = current_setting('nexastrike.lot2_null_banned_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  0::bigint,
  'a NULL-banned profile cannot update its own user row'
);
SELECT is(
  (
    WITH deleted_profile AS (
      DELETE FROM public.users
      WHERE id = current_setting('nexastrike.lot2_null_banned_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_profile
  ),
  0::bigint,
  'a NULL-banned profile cannot delete its own user row'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT lives_ok(
  pg_catalog.format(
    'UPDATE public.clips SET file_path = %L WHERE id = %s',
    'https://images.nexa-strike.com/clips/lot2-banned.mp4',
    current_setting('nexastrike.lot2_banned_clip_id')
  ),
  'service-role image maintenance can update a clip file path'
);
SELECT is(
  (
    SELECT file_path
    FROM public.clips
    WHERE id = current_setting('nexastrike.lot2_banned_clip_id')::integer
  ),
  'https://images.nexa-strike.com/clips/lot2-banned.mp4'::text,
  'the maintenance update changes only the technical image reference'
);
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.clips SET title = %L WHERE id = %s',
    'Lot 2 service-role content update',
    current_setting('nexastrike.lot2_banned_clip_id')
  ),
  '42501',
  NULL,
  'service_role cannot use the maintenance exception to edit clip content'
);
SELECT throws_ok(
  $$
    INSERT INTO public.suggestions (title, description, user_id, status)
    VALUES (
      'Lot 2 service-role suggestion',
      'Not a maintenance write',
      current_setting('nexastrike.lot2_banned_profile_id')::integer,
      'pending'
    )
  $$,
  '42501',
  NULL,
  'service_role cannot create community content without an Auth identity'
);
SELECT throws_ok(
  pg_catalog.format(
    'UPDATE public.comments SET content = %L WHERE id = %s',
    'Lot 2 service-role comment update',
    current_setting('nexastrike.lot2_banned_comment_id')
  ),
  '42501',
  NULL,
  'service_role cannot use maintenance access to edit comments'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'not_found',
  'a valid Auth session without a profile remains explicitly absent'
);
SELECT ok(
  private.current_profile_id() IS NULL,
  'an absent profile has no business profile ID for RLS ownership'
);
SELECT ok(
  NOT private.current_profile_is_active(),
  'an absent profile is inactive for content mutations'
);
SELECT is(
  (SELECT count(*) FROM public.users),
  0::bigint,
  'an absent profile cannot read a different profile by email'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = current_setting('nexastrike.lot2_normal_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  0::bigint,
  'an absent profile cannot update another user row'
);
SELECT is(
  (
    WITH deleted_profile AS (
      DELETE FROM public.users
      WHERE id = current_setting('nexastrike.lot2_normal_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_profile
  ),
  0::bigint,
  'an absent profile cannot delete another user row'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"66666666-6666-4666-8666-666666666666","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'reconciliation_required',
  'an email-matching historical profile remains unlinked'
);
SELECT ok(
  NOT private.current_profile_is_active(),
  'an unlinked historical profile is inactive for content mutations'
);
SELECT ok(NOT private.is_admin(), 'an unlinked historical admin cannot gain admin access by email');
SELECT is(
  (SELECT count(*) FROM public.users),
  0::bigint,
  'an unlinked profile is not exposed as the current profile'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = current_setting('nexastrike.lot2_legacy_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  0::bigint,
  'an unlinked profile cannot update its email-matching historical row'
);
SELECT is(
  (
    WITH deleted_profile AS (
      DELETE FROM public.users
      WHERE id = current_setting('nexastrike.lot2_legacy_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_profile
  ),
  0::bigint,
  'an unlinked profile cannot delete its email-matching historical row'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'identity_conflict',
  'a linked profile conflicting with the current Auth email is rejected'
);
SELECT ok(
  NOT private.current_profile_is_active(),
  'an identity-conflicted profile is inactive for content mutations'
);
SELECT ok(NOT private.is_admin(), 'an identity-conflicted administrator is not authorized');
SELECT is(
  (SELECT count(*) FROM public.users),
  0::bigint,
  'identity conflict blocks access to both candidate profiles'
);
SELECT is(
  (
    WITH updated_profile AS (
      UPDATE public.users
      SET username = username
      WHERE id = current_setting('nexastrike.lot2_conflict_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM updated_profile
  ),
  0::bigint,
  'an identity-conflicted profile cannot update an email-matching candidate row'
);
SELECT is(
  (
    WITH deleted_profile AS (
      DELETE FROM public.users
      WHERE id = current_setting('nexastrike.lot2_conflict_profile_id')::integer
      RETURNING id
    )
    SELECT count(*) FROM deleted_profile
  ),
  0::bigint,
  'an identity-conflicted profile cannot delete an email-matching candidate row'
);

RESET ROLE;
REVOKE DELETE ON TABLE public.users FROM authenticated;
SELECT * FROM finish();
ROLLBACK;
