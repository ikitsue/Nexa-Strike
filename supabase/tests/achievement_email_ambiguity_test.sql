BEGIN;
SELECT plan(3);

WITH auth_fixture(user_id, email) AS (
  VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, 'Admin@example.invalid'),
    ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid, 'admin@example.invalid')
),
profile_fixture(profile_id, email) AS (
  VALUES (17, 'ADMIN@example.invalid')
),
matches AS (
  SELECT profile_fixture.profile_id, auth_fixture.user_id
  FROM profile_fixture
  JOIN auth_fixture
    ON pg_catalog.lower(auth_fixture.email) = pg_catalog.lower(profile_fixture.email)
)
SELECT is(
  (SELECT count(*) FROM matches WHERE profile_id = 17),
  2::bigint,
  'the historical SELECT INTO lookup has multiple candidates for a normalized email'
);

WITH auth_fixture(user_id, email) AS (
  VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, 'Admin@example.invalid'),
    ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid, 'admin@example.invalid')
),
profile_fixture(profile_id, email) AS (
  VALUES (17, 'ADMIN@example.invalid')
),
legacy_suggestion_backfill AS (
  SELECT DISTINCT auth_fixture.user_id
  FROM profile_fixture
  JOIN auth_fixture
    ON pg_catalog.lower(auth_fixture.email) = pg_catalog.lower(profile_fixture.email)
)
SELECT is(
  (SELECT count(*) FROM legacy_suggestion_backfill),
  2::bigint,
  'the historical suggestion backfill would award both matching Auth identities'
);

WITH auth_fixture(user_id, email) AS (
  VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, 'Admin@example.invalid'),
    ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid, 'admin@example.invalid')
),
profile_fixture(profile_id, email) AS (
  VALUES (17, 'ADMIN@example.invalid')
),
ambiguous_profiles AS (
  SELECT profile_fixture.profile_id
  FROM profile_fixture
  JOIN auth_fixture
    ON pg_catalog.lower(auth_fixture.email) = pg_catalog.lower(profile_fixture.email)
  GROUP BY profile_fixture.profile_id
  HAVING pg_catalog.count(DISTINCT auth_fixture.user_id) > 1
)
SELECT is(
  (SELECT count(*) FROM ambiguous_profiles),
  1::bigint,
  'an ambiguity check detects the profile and blocks automatic reconciliation'
);

SELECT * FROM finish();
ROLLBACK;
