BEGIN;
SELECT plan(5);
\ir fixtures/jwt_claim_compatibility.sql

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
    '81000000-0000-4000-8000-000000000001',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'profile-banned-false@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"profile_banned_false"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '81000000-0000-4000-8000-000000000002',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'profile-banned-true@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"profile_banned_true"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '81000000-0000-4000-8000-000000000003',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'profile-banned-null@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"profile_banned_null"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '81000000-0000-4000-8000-000000000004',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'profile-banned-absent@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"profile_banned_absent"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  );

UPDATE public.users
SET banned = false
WHERE auth_user_id = '81000000-0000-4000-8000-000000000001';

UPDATE public.users
SET banned = true
WHERE auth_user_id = '81000000-0000-4000-8000-000000000002';

UPDATE public.users
SET banned = NULL
WHERE auth_user_id = '81000000-0000-4000-8000-000000000003';

DELETE FROM public.users
WHERE auth_user_id = '81000000-0000-4000-8000-000000000004';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"81000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT is(
  public.get_my_profile() #>> '{profile,banned}',
  'false',
  'an explicitly active profile remains active'
);

SET LOCAL request.jwt.claims =
  '{"sub":"81000000-0000-4000-8000-000000000002","role":"authenticated"}';
SELECT is(
  public.get_my_profile() #>> '{profile,banned}',
  'true',
  'a banned profile remains inactive'
);

SET LOCAL request.jwt.claims =
  '{"sub":"81000000-0000-4000-8000-000000000003","role":"authenticated"}';
SELECT is(
  public.get_my_profile() #>> '{profile,banned}',
  'true',
  'a NULL-banned profile is exposed as inactive'
);

SET LOCAL request.jwt.claims =
  '{"sub":"81000000-0000-4000-8000-000000000004","role":"authenticated"}';
SELECT is(
  public.get_my_profile() ->> 'status',
  'not_found',
  'an Auth user without a profile remains unresolved'
);
SELECT ok(
  public.get_my_profile() -> 'profile' = 'null'::jsonb,
  'an unresolved profile is not exposed as active'
);

SELECT * FROM finish();
ROLLBACK;
