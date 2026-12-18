BEGIN;
SELECT plan(42);
\ir fixtures/jwt_claim_compatibility.sql

INSERT INTO auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
VALUES
  (
    '10000000-0000-4000-8000-000000000001',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated', 'authenticated', 'r2-lot3-admin-20261117@example.invalid', '',
    pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, pg_catalog.now(), pg_catalog.now()
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated', 'authenticated', 'r2-lot3-user-20261117@example.invalid', '',
    pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, pg_catalog.now(), pg_catalog.now()
  ),
  (
    '10000000-0000-4000-8000-000000000003',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated', 'authenticated', 'r2-lot3-banned-20261117@example.invalid', '',
    pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, pg_catalog.now(), pg_catalog.now()
  ),
  (
    '10000000-0000-4000-8000-000000000005',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated', 'authenticated', 'r2-lot3-null-banned-20261117@example.invalid', '',
    pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb,
    '{}'::jsonb, pg_catalog.now(), pg_catalog.now()
  );
UPDATE public.users AS profile
SET
  username = fixture.username,
  role = fixture.role,
 banned = fixture.banned
FROM (
 VALUES
   ('r2-lot3-admin-20261117@example.invalid', 'r2_lot3_admin_20261117', 'admin', false),
   ('r2-lot3-user-20261117@example.invalid', 'r2_lot3_user_20261117', 'user', false),
   ('r2-lot3-banned-20261117@example.invalid', 'r2_lot3_banned_20261117', 'admin', true),
   ('r2-lot3-null-banned-20261117@example.invalid', 'r2_lot3_null_banned_20261117', 'admin', NULL)
) AS fixture(email, username, role, banned)
WHERE profile.email = fixture.email;
INSERT INTO public.users (email, username, role, banned)
VALUES (
 'r2-lot3-unlinked-20261117@example.invalid',
 'r2_lot3_unlinked_20261117',
 'admin',
 false
);
INSERT INTO public.maps (name, image_url)
VALUES (
  'R2 referenced image test',
  'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000003.png'
);
CREATE TEMP TABLE r2_test_requests (
  public_url text PRIMARY KEY,
  request_id uuid,
  lease_token uuid,
  previous_lease_token uuid,
  status text
);
GRANT ALL ON TABLE pg_temp.r2_test_requests TO authenticated, service_role;

SELECT ok(
  has_function_privilege('authenticated', 'public.consume_r2_upload_rate_limit()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.consume_r2_upload_rate_limit()', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.consume_r2_upload_rate_limit()', 'EXECUTE'),
  'only authenticated users can call the upload limiter'
);
SELECT ok(
  has_function_privilege('authenticated', 'public.request_r2_image_deletion(text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.request_r2_image_deletion(text)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.request_r2_image_deletion(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.begin_r2_image_deletion(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.begin_r2_image_deletion(text,uuid,text,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('service_role', 'public.begin_r2_image_deletion(text,uuid,text,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.complete_r2_image_deletion(text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.claim_r2_image_deletion_requests(integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.claim_r2_image_deletion_requests(integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)', 'EXECUTE'),
  'only linked users can request deletion and only the server worker can claim or finalize'
);
SELECT ok(
  (
    SELECT NOT rpc.prosecdef
      AND rpc.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS rpc
    WHERE rpc.oid = 'public.consume_r2_upload_rate_limit()'::regprocedure
  )
  AND has_function_privilege(
    'authenticated', 'private.consume_r2_upload_rate_limit_for_current_user()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon', 'private.consume_r2_upload_rate_limit_for_current_user()', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'service_role', 'private.consume_r2_upload_rate_limit_for_current_user()', 'EXECUTE'
  )
  AND (
    SELECT helper.prosecdef
      AND helper.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS helper
    WHERE helper.oid =
      'private.consume_r2_upload_rate_limit_for_current_user()'::regprocedure
  ),
  'the public limiter is SECURITY INVOKER and its private implementation is restricted'
);
SELECT ok(
  (
    SELECT NOT rpc.prosecdef
      AND rpc.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS rpc
    WHERE rpc.oid = 'public.request_r2_image_deletion(text)'::regprocedure
  )
  AND has_function_privilege(
    'authenticated', 'private.request_r2_image_deletion_for_current_user(text)', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'anon', 'private.request_r2_image_deletion_for_current_user(text)', 'EXECUTE'
  )
  AND NOT has_function_privilege(
    'service_role', 'private.request_r2_image_deletion_for_current_user(text)', 'EXECUTE'
  )
  AND (
    SELECT helper.prosecdef
      AND helper.proconfig @> ARRAY['search_path=""']::text[]
    FROM pg_catalog.pg_proc AS helper
    WHERE helper.oid =
      'private.request_r2_image_deletion_for_current_user(text)'::regprocedure
  ),
  'the public deletion RPC is SECURITY INVOKER and its private implementation is restricted'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'private.r2_image_deletion_requests', 'SELECT')
  AND NOT has_table_privilege('service_role', 'private.r2_image_deletion_requests', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'private.r2_upload_rate_limits', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'private.r2_image_deletions', 'SELECT'),
  'request, lease, and rate-limit rows are not directly readable'
);
SELECT is(
  (
    SELECT count(*)::integer
    FROM pg_catalog.pg_policy AS policy
    WHERE policy.polrelid = ANY(ARRAY[
      'private.r2_image_deletion_legacy_transfers'::regclass::oid,
      'private.r2_image_deletion_requests'::regclass::oid,
      'private.r2_image_deletions'::regclass::oid,
      'private.r2_upload_rate_limits'::regclass::oid
    ])
      AND policy.polname = 'deny direct API access'
      AND NOT policy.polpermissive
      AND policy.polcmd = '*'
      AND policy.polroles = ARRAY[0::oid]
      AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'false'
      AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'false'
  ),
  4,
  'private R2 tables have explicit restrictive deny policies'
);
SELECT ok(
  NOT has_table_privilege('service_role', 'private.r2_image_deletion_requests', 'INSERT')
  AND NOT has_table_privilege('service_role', 'private.r2_image_deletion_requests', 'UPDATE'),
  'the server role cannot invent or directly finalize deletion requests'
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';

SELECT is(
  (SELECT count(*) FROM generate_series(1, 10) WHERE public.consume_r2_upload_rate_limit()),
  10::bigint,
  'the shared rate limit permits ten uploads in the window'
);
SELECT ok(
  NOT public.consume_r2_upload_rate_limit(),
  'the shared rate limit rejects the eleventh upload'
);

RESET ROLE;
UPDATE private.r2_upload_rate_limits
SET window_started_at = pg_catalog.now() - INTERVAL '61 minutes'
WHERE user_id = '10000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';
SELECT ok(
  public.consume_r2_upload_rate_limit(),
  'the shared rate limit resets after the hour window'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';

WITH request_result AS (
  SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000002.png'
  ) AS response
)
INSERT INTO pg_temp.r2_test_requests (public_url, request_id, status)
SELECT
  'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000002.png',
  (response ->> 'request_id')::uuid,
  response ->> 'status'
FROM request_result;
SELECT is(
  (SELECT status FROM pg_temp.r2_test_requests
   WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
  'pending',
  'a correctly linked administrator creates a durable request'
);
SELECT is(
  (public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000002.png'
  ) ->> 'request_id')::uuid,
  (SELECT request_id FROM pg_temp.r2_test_requests
   WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
  'duplicate requests return the existing request ID'
);
SELECT throws_ok(
  $$INSERT INTO public.maps (name, image_url)
    VALUES (
      'R2 deletion race test',
      'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000002.png'
    )$$,
  '55000',
  NULL,
  'a reference cannot be created while deletion is pending'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000004","email":"r2-hardening-unlinked@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'an unlinked historical administrator cannot request deletion by email'
);
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000002","email":"r2-hardening-user@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000006/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'a linked non-admin cannot request deletion of an arbitrary map image'
);
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000003","email":"r2-hardening-banned@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000006/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'a banned linked administrator cannot request deletion'
);
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000005","email":"r2-hardening-null-banned@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000006/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'a linked administrator with banned NULL cannot request deletion'
);
SELECT throws_ok(
  $$SELECT public.consume_r2_upload_rate_limit()$$,
  '42501',
  NULL,
  'a linked profile with banned NULL cannot consume the upload allowance'
);
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000002","email":"r2-hardening-user@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000003.png'
  )$$,
  '42501',
  NULL,
  'a linked non-admin cannot request deletion of an arbitrary map image'
);

WITH request_result AS (
  SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/clips/images/10000000-0000-4000-8000-000000000002/10000000-0000-4000-8000-000000000005.png'
  ) AS response
)
INSERT INTO pg_temp.r2_test_requests (public_url, request_id, status)
SELECT
  'https://images.nexa-strike.com/clips/images/10000000-0000-4000-8000-000000000002/10000000-0000-4000-8000-000000000005.png',
  (response ->> 'request_id')::uuid,
  response ->> 'status'
FROM request_result;
SELECT is(
  (SELECT status FROM pg_temp.r2_test_requests
   WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000005.png'),
  'pending',
  'a linked non-admin may request cleanup of their own clip image'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';
SELECT is(
  public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000003.png'
  ) ->> 'status',
  'referenced',
  'an image with an existing reference is not queued'
);
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion('https://images.nexa-strike.com.evil.example/maps/image.png')$$,
  '22023',
  NULL,
  'the request rejects URLs outside the exact public image host and key grammar'
);
WITH urls(public_url) AS (
  VALUES
    ('https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000007.png'),
    ('https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000008.png')
),
requests AS (
  SELECT public_url, public.request_r2_image_deletion(public_url) AS response
  FROM urls
)
INSERT INTO pg_temp.r2_test_requests (public_url, request_id, status)
SELECT public_url, (response ->> 'request_id')::uuid, response ->> 'status'
FROM requests;

RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL request.jwt.claims = '{"role":"anon"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'a request without an authenticated JWT is denied'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT throws_ok(
  $$SELECT public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000006.png'
  )$$,
  '42501',
  NULL,
  'service_role cannot create a deletion request from a supplied URL'
);
WITH claimed AS (
  SELECT * FROM public.claim_r2_image_deletion_requests(5)
)
UPDATE pg_temp.r2_test_requests AS stored_request
SET
  previous_lease_token = stored_request.lease_token,
  request_id = claimed.request_id,
  lease_token = claimed.lease_token,
  status = 'processing'
FROM claimed
WHERE stored_request.public_url = claimed.public_url;
SELECT is(
  (SELECT count(*) FROM pg_temp.r2_test_requests WHERE status = 'processing'),
  4::bigint,
  'the worker claims all pending requests under distinct leases'
);
SELECT ok(
  (SELECT pg_catalog.count(DISTINCT lease_token) = 4
   FROM pg_temp.r2_test_requests
   WHERE status = 'processing'),
  'claimed requests have distinct lease tokens'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$INSERT INTO public.maps (name, image_url)
    VALUES (
      'R2 processing deletion reference test',
      'https://images.nexa-strike.com/clips/images/10000000-0000-4000-8000-000000000002/10000000-0000-4000-8000-000000000005.png'
    )$$,
  '55000',
  NULL,
  'a processing deletion cannot be re-referenced'
);
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    true,
    NULL
  ),
  'lease_lost',
  'an unknown or mismatched lease cannot finalize a request'
);
SELECT is(
  public.finish_r2_image_deletion_request(
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    true,
    NULL
  ),
  'lease_lost',
  'an unknown request ID cannot be finalized by the worker'
);
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    (SELECT lease_token FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    false,
    'r2_delete_failed'
  ),
  'retry_scheduled',
  'a transient worker failure schedules a retry'
);
RESET ROLE;
SELECT ok(
  (SELECT status = 'pending' AND attempts = 1 AND next_attempt_at > pg_catalog.now()
   FROM private.r2_image_deletion_requests
   WHERE request_id = (
     SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
   )),
  'a retry clears its lease, increments attempts, and applies backoff'
);
UPDATE private.r2_image_deletion_requests
SET next_attempt_at = pg_catalog.now()
WHERE request_id = (
  SELECT request_id FROM pg_temp.r2_test_requests
  WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
);
SET LOCAL ROLE service_role;
WITH claimed AS (
  SELECT * FROM public.claim_r2_image_deletion_requests(5)
)
UPDATE pg_temp.r2_test_requests AS stored_request
SET
  previous_lease_token = stored_request.lease_token,
  lease_token = claimed.lease_token,
  status = 'processing'
FROM claimed
WHERE stored_request.request_id = claimed.request_id;
RESET ROLE;
SELECT is(
  (SELECT attempts FROM private.r2_image_deletion_requests
   WHERE request_id = (
     SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
   )),
  2,
  'a retry is reclaimed with an incremented attempt count'
);
UPDATE private.r2_image_deletion_requests
SET lease_until = pg_catalog.now() - INTERVAL '1 second'
WHERE request_id = (
  SELECT request_id FROM pg_temp.r2_test_requests
  WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
);
SET LOCAL ROLE service_role;
WITH claimed AS (
  SELECT * FROM public.claim_r2_image_deletion_requests(5)
)
UPDATE pg_temp.r2_test_requests AS stored_request
SET
  previous_lease_token = stored_request.lease_token,
  lease_token = claimed.lease_token,
  status = 'processing'
FROM claimed
WHERE stored_request.request_id = claimed.request_id;
RESET ROLE;
SELECT ok(
  (SELECT attempts = 3 AND lease_until > pg_catalog.now()
   FROM private.r2_image_deletion_requests
   WHERE request_id = (
     SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
   )),
  'an expired lease can be reclaimed with a fresh lease'
);
SET LOCAL ROLE service_role;
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    (SELECT previous_lease_token FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    true,
    NULL
  ),
  'lease_lost',
  'a worker holding the expired lease cannot finalize after reassignment'
);
RESET ROLE;
ALTER TABLE public.maps DISABLE TRIGGER guard_maps_r2_image_reference;
INSERT INTO public.maps (name, image_url)
VALUES (
  'R2 reference reappeared test',
  'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000007.png'
);
ALTER TABLE public.maps ENABLE TRIGGER guard_maps_r2_image_reference;
SET LOCAL ROLE service_role;
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    (SELECT lease_token FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'),
    true,
    NULL
  ),
  'failed',
  'finalization refuses an image that became referenced again'
);
RESET ROLE;
SELECT is(
  (SELECT last_error_code FROM private.r2_image_deletion_requests
   WHERE request_id = (
     SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000007.png'
   )),
  'reference_detected',
  'a newly reappeared reference permanently prevents deletion'
);
DELETE FROM public.maps WHERE name = 'R2 reference reappeared test';
UPDATE private.r2_image_deletion_requests
SET
  status = 'pending',
  attempts = 7,
  next_attempt_at = pg_catalog.now(),
  lease_token = NULL,
  lease_until = NULL
WHERE request_id = (
  SELECT request_id FROM pg_temp.r2_test_requests
  WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000008.png'
);
SET LOCAL ROLE service_role;
DO $terminal_failure$
DECLARE
  deletion_request_id uuid := (
    SELECT request_id FROM pg_temp.r2_test_requests
    WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000008.png'
  );
  current_lease_token uuid;
  failure_result text;
BEGIN
  SELECT claimed.lease_token
  INTO current_lease_token
  FROM public.claim_r2_image_deletion_requests(5) AS claimed
  WHERE claimed.request_id = deletion_request_id;

  IF current_lease_token IS NULL THEN
    RAISE EXCEPTION 'Expected the worker to claim the final attempt';
  END IF;

  failure_result := public.finish_r2_image_deletion_request(
    deletion_request_id,
    current_lease_token,
    false,
    'r2_delete_failed'
  );

  IF failure_result <> 'failed' THEN
    RAISE EXCEPTION 'Expected the eighth attempt to fail permanently';
  END IF;
END;
$terminal_failure$;
RESET ROLE;
SELECT ok(
  (SELECT status = 'failed' AND attempts = 8
   FROM private.r2_image_deletion_requests
   WHERE request_id = (
     SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000008.png'
   )),
  'the eighth failed attempt is terminal'
);
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$INSERT INTO public.maps (name, image_url)
    VALUES (
      'R2 failed deletion reference test',
      'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000008.png'
    )$$,
  '55000',
  NULL,
  'a failed deletion cannot be re-referenced while its object state is uncertain'
);
SELECT is(
  public.request_r2_image_deletion(
    'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000008.png'
  ) ->> 'status',
  'pending',
  'a failed tombstone can be retried without allowing the URL to be reused'
);
RESET ROLE;
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
    (SELECT lease_token FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
    true,
    NULL
  ),
  'completed',
  'the worker can finalize only the request and lease it claimed'
);
SELECT is(
  public.finish_r2_image_deletion_request(
    (SELECT request_id FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
    (SELECT lease_token FROM pg_temp.r2_test_requests
     WHERE public_url LIKE '%/10000000-0000-4000-8000-000000000002.png'),
    true,
    NULL
  ),
  'lease_lost',
  'a completed request cannot be finalized again'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-4000-8000-000000000001","email":"r2-hardening-admin@example.invalid","role":"authenticated"}';
SELECT throws_ok(
  $$INSERT INTO public.maps (name, image_url)
    VALUES (
      'R2 completed deletion reference test',
      'https://images.nexa-strike.com/maps/10000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000002.png'
    )$$,
  '55000',
  NULL,
  'a completed deletion cannot be re-referenced'
);

SELECT * FROM finish();
ROLLBACK;
