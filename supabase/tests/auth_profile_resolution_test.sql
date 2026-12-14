BEGIN;
SELECT plan(22);
\ir fixtures/jwt_claim_compatibility.sql

INSERT INTO public.users (email, username, role)
VALUES
  ('legacy-linked@example.invalid', 'legacy_linked', 'user'),
  ('legacy-unverified@example.invalid', 'legacy_unverified', 'user');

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
    'linked@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"linked_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'unmatched@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"unmatched_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '33333333-3333-4333-8333-333333333333',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'unverified-start@example.invalid',
    '',
    NULL,
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"unverified_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'changed-start@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"changed_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '55555555-5555-4555-8555-555555555555',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'candidate-start@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"candidate_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  );

DELETE FROM public.users
WHERE auth_user_id IN (
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333'
);

UPDATE auth.users
SET email = 'legacy-linked@example.invalid'
WHERE id = '22222222-2222-4222-8222-222222222222';

UPDATE auth.users
SET email = 'legacy-unverified@example.invalid'
WHERE id = '33333333-3333-4333-8333-333333333333';

UPDATE auth.users
SET email = 'changed-after-link@example.invalid'
WHERE id = '44444444-4444-4444-8444-444444444444';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

SELECT ok(
  has_function_privilege('authenticated', 'public.get_my_profile()', 'EXECUTE'),
  'authenticated users can execute the current-user profile RPC'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_my_profile()', 'EXECUTE'),
  'anonymous users cannot execute the current-user profile RPC'
);
SELECT ok(
  NOT has_function_privilege('service_role', 'public.get_my_profile()', 'EXECUTE'),
  'service_role cannot execute the client profile RPC'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS profile_rpc
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(
        profile_rpc.proacl,
        pg_catalog.acldefault('f', profile_rpc.proowner)
      )
    ) AS acl
    WHERE profile_rpc.oid = 'public.get_my_profile()'::regprocedure
      AND acl.grantee = 0::oid
      AND acl.privilege_type = 'EXECUTE'
  ),
  'PUBLIC has no EXECUTE privilege on the profile RPC'
);
SELECT ok(
  has_function_privilege('postgres', 'private.resolve_current_profile()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'private.resolve_current_profile()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'private.resolve_current_profile()', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'private.resolve_current_profile()', 'EXECUTE'),
  'postgres can call the resolver internally while API roles cannot'
);
SELECT ok(
  (
    SELECT profile_resolver.prosecdef
      AND profile_resolver.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS profile_resolver
    WHERE profile_resolver.oid = 'private.resolve_current_profile()'::regprocedure
  ),
  'private resolver is SECURITY DEFINER with an empty search_path'
);
SELECT ok(
  has_function_privilege(
    'authenticated', 'private.get_my_profile_for_current_user()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon', 'private.get_my_profile_for_current_user()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'service_role', 'private.get_my_profile_for_current_user()', 'EXECUTE'
  )
  AND (
    SELECT profile_helper.prosecdef
      AND profile_helper.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS profile_helper
    WHERE profile_helper.oid =
      'private.get_my_profile_for_current_user()'::regprocedure
  ),
  'private profile implementation is SECURITY DEFINER and executable only by authenticated'
);
SELECT ok(
  (
    SELECT NOT profile_rpc.prosecdef
      AND profile_rpc.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS profile_rpc
    WHERE profile_rpc.oid = 'public.get_my_profile()'::regprocedure
  ),
  'public RPC is SECURITY INVOKER with an empty search_path'
);
SELECT is(
  (
    SELECT pronargs::integer
    FROM pg_catalog.pg_proc
    WHERE oid = 'public.get_my_profile()'::regprocedure
  ),
  0,
  'profile RPC accepts no target identity'
);
SELECT is(
  public.get_my_profile() ->> 'status',
  'resolved',
  'profile resolves by the current Auth UUID'
);
SELECT is(
  public.get_my_profile() #>> '{profile,username}',
  'linked_profile',
  'RPC returns the profile linked to the authenticated UUID'
);
SELECT ok(
  NOT ((public.get_my_profile() #> '{profile}') ? 'auth_user_id'),
  'RPC does not expose the Auth linkage column'
);

SET LOCAL request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'reconciliation_required',
  'verified email does not automatically link a legacy profile'
);

SET LOCAL request.jwt.claims =
  '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'reconciliation_required',
  'unverified email cannot resolve an unlinked profile'
);

SET LOCAL request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
RESET ROLE;
UPDATE auth.users
SET email = 'unmatched@example.invalid'
WHERE id = '22222222-2222-4222-8222-222222222222';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'not_found',
  'a valid Auth user without a profile is reported as not found'
);

SET LOCAL request.jwt.claims =
  '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'resolved',
  'email changes do not break an existing UUID linkage'
);
SELECT is(
  public.get_my_profile() #>> '{profile,email}',
  'changed-start@example.invalid',
  'resolved profile retains its own business email'
);
RESET ROLE;

SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users
    WHERE email = 'legacy-linked@example.invalid'
      AND auth_user_id IS NULL
  ),
  'legacy profile remains unlinked after resolution'
);

ALTER TABLE public.users DISABLE TRIGGER guard_auth_user_id_link;
SELECT throws_ok(
  $test$
    UPDATE public.users
    SET auth_user_id = '11111111-1111-4111-8111-111111111111'
    WHERE email = 'changed-start@example.invalid'
  $test$,
  '23505',
  NULL,
  'auth_user_id cannot be assigned to multiple profiles'
);

DROP INDEX public.users_auth_user_id_key;
INSERT INTO public.users (email, username, role, auth_user_id)
VALUES (
  'second-linked-profile@example.invalid',
  'second_linked_profile',
  'user',
  '11111111-1111-4111-8111-111111111111'
);
ALTER TABLE public.users ENABLE TRIGGER guard_auth_user_id_link;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'identity_conflict',
  'multiple profiles linked to one UUID are rejected'
);
RESET ROLE;
DELETE FROM public.users
WHERE email = 'second-linked-profile@example.invalid';
CREATE UNIQUE INDEX users_auth_user_id_key
  ON public.users (auth_user_id)
  WHERE auth_user_id IS NOT NULL;

DROP INDEX public.users_email_lower_key;
INSERT INTO public.users (email, username, role)
VALUES
  ('candidate-one@example.invalid', 'candidate_one', 'user'),
  ('CANDIDATE-ONE@example.invalid', 'candidate_two', 'user');
UPDATE auth.users
SET email = 'CANDIDATE-ONE@example.invalid'
WHERE id = '55555555-5555-4555-8555-555555555555';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'identity_conflict',
  'multiple case-insensitive email candidates are rejected'
);
RESET ROLE;
DELETE FROM public.users
WHERE email IN ('candidate-one@example.invalid', 'CANDIDATE-ONE@example.invalid');
CREATE UNIQUE INDEX users_email_lower_key
  ON public.users (pg_catalog.lower(email));

DELETE FROM auth.users
WHERE id = '11111111-1111-4111-8111-111111111111';
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.users
    WHERE email = 'linked@example.invalid'
      AND auth_user_id IS NULL
  ),
  'deleting the Auth user preserves the profile and clears its UUID link'
);

SELECT * FROM finish();
ROLLBACK;
