BEGIN;
SELECT plan(12);

CREATE TEMP TABLE r2_legacy_transfer_context ON COMMIT DROP AS
SELECT
  pg_catalog.gen_random_uuid() AS requester_id,
  'https://images.nexa-strike.com/legacy/maps/' ||
    pg_catalog.gen_random_uuid()::text || '.png' AS conflict_url,
  'https://images.nexa-strike.com/legacy/maps/' ||
    pg_catalog.gen_random_uuid()::text || '.png' AS completed_conflict_url,
  'https://images.nexa-strike.com/legacy/maps/' ||
    pg_catalog.gen_random_uuid()::text || '.png' AS failure_url,
  'https://images.nexa-strike.com/legacy/maps/' ||
    pg_catalog.gen_random_uuid()::text || '.png' AS completed_url,
  'https://images.nexa-strike.com/legacy/maps/' ||
    pg_catalog.gen_random_uuid()::text || '.png' AS invalid_completed_url,
  pg_catalog.now() - INTERVAL '2 hours' AS durable_requested_at,
  pg_catalog.now() - INTERVAL '1 hour' AS legacy_requested_at,
  pg_catalog.now() AS legacy_completed_at,
  NULL::uuid AS durable_request_id,
  NULL::uuid AS completed_conflict_request_id;

WITH inserted AS (
  INSERT INTO private.r2_image_deletion_requests (
    public_url,
    status,
    requested_by_auth_user_id,
    requested_at,
    next_attempt_at,
    attempts,
    last_error_code
  )
  SELECT
    conflict_url,
    'failed',
    requester_id,
    durable_requested_at,
    durable_requested_at,
    8,
    'r2_delete_failed'
  FROM r2_legacy_transfer_context
  RETURNING request_id
)
UPDATE r2_legacy_transfer_context AS context
SET durable_request_id = inserted.request_id
FROM inserted;

WITH inserted AS (
  INSERT INTO private.r2_image_deletion_requests (
    public_url,
    status,
    requested_by_auth_user_id,
    requested_at,
    next_attempt_at,
    attempts,
    last_error_code
  )
  SELECT
    completed_conflict_url,
    'failed',
    requester_id,
    durable_requested_at,
    durable_requested_at,
    5,
    'r2_delete_failed'
  FROM r2_legacy_transfer_context
  RETURNING request_id
)
UPDATE r2_legacy_transfer_context AS context
SET completed_conflict_request_id = inserted.request_id
FROM inserted;

INSERT INTO private.r2_image_deletions (
  public_url,
  status,
  requested_by,
  requested_at
)
SELECT conflict_url, 'pending', requester_id, legacy_requested_at
FROM r2_legacy_transfer_context;

INSERT INTO private.r2_image_deletions (
  public_url,
  status,
  requested_by,
  requested_at,
  completed_at
)
SELECT
  completed_conflict_url,
  'completed',
  requester_id,
  legacy_requested_at,
  legacy_completed_at
FROM r2_legacy_transfer_context;
SELECT ok(
  (
    SELECT
      deletion_request.status = 'completed'
      AND deletion_request.completed_at = context.legacy_completed_at
      AND deletion_request.request_id = context.completed_conflict_request_id
      AND transfer_record.outcome = 'legacy_completed'
      AND transfer_record.previous_status = 'failed'
      AND transfer_record.previous_attempts = 5
      AND transfer_record.previous_error_code = 'r2_delete_failed'
      AND transfer_record.legacy_completed_at = context.legacy_completed_at
    FROM private.r2_image_deletion_requests AS deletion_request
    JOIN private.r2_image_deletion_legacy_transfers AS transfer_record
      ON transfer_record.request_id = deletion_request.request_id
    CROSS JOIN r2_legacy_transfer_context AS context
    WHERE deletion_request.public_url = context.completed_conflict_url
  ),
  'a completed legacy row promotes an existing failed durable request to a tombstone without losing failure history'
);

SELECT is(
  (
    SELECT request_id
    FROM private.r2_image_deletion_requests
    WHERE public_url = (SELECT conflict_url FROM r2_legacy_transfer_context)
  ),
  (SELECT durable_request_id FROM r2_legacy_transfer_context),
  'legacy pending reactivates the existing failed request instead of creating a duplicate'
);
SELECT ok(
  (
    SELECT status = 'pending'
      AND attempts = 0
      AND lease_token IS NULL
      AND lease_until IS NULL
      AND completed_at IS NULL
      AND last_error_code IS NULL
    FROM private.r2_image_deletion_requests
    WHERE public_url = (SELECT conflict_url FROM r2_legacy_transfer_context)
  ),
  'the failed request becomes claimable while retaining its durable request identity'
);
SELECT ok(
  (
    SELECT outcome = 'reactivated_failed'
      AND previous_status = 'failed'
      AND previous_attempts = 8
      AND previous_error_code = 'r2_delete_failed'
      AND legacy_requested_by = context.requester_id
      AND transfer_record.legacy_requested_at = context.legacy_requested_at
    FROM private.r2_image_deletion_legacy_transfers AS transfer_record
    CROSS JOIN r2_legacy_transfer_context AS context
    WHERE transfer_record.public_url = context.conflict_url
  ),
  'transfer history preserves the failed state and legacy request identity'
);
SELECT is(
  (
    SELECT count(*)
    FROM private.r2_image_deletion_legacy_transfers
    WHERE public_url = (SELECT conflict_url FROM r2_legacy_transfer_context)
  ),
  1::bigint,
  'a source request has one transfer ledger row'
);

UPDATE private.r2_image_deletion_requests
SET status = 'failed',
    attempts = 8,
    next_attempt_at = pg_catalog.now(),
    last_error_code = 'r2_delete_failed'
WHERE public_url = (SELECT conflict_url FROM r2_legacy_transfer_context);
UPDATE private.r2_image_deletions
SET status = 'pending'
WHERE public_url = (SELECT conflict_url FROM r2_legacy_transfer_context);
SELECT ok(
  (
    SELECT status = 'failed'
      AND attempts = 8
      AND (
        SELECT count(*)
        FROM private.r2_image_deletion_legacy_transfers
        WHERE public_url = context.conflict_url
      ) = 1
    FROM private.r2_image_deletion_requests AS deletion_request
    CROSS JOIN r2_legacy_transfer_context AS context
    WHERE deletion_request.public_url = context.conflict_url
  ),
  're-running the transfer does not repeatedly reset a later failed attempt'
);

CREATE FUNCTION public.fail_r2_transfer_history_test()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'forced transfer event failure'
    USING ERRCODE = 'P0001';
END;
$function$;
CREATE TRIGGER fail_r2_transfer_history_test
  BEFORE INSERT ON private.r2_image_deletion_legacy_transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.fail_r2_transfer_history_test();

SELECT throws_ok(
  pg_catalog.format(
    'INSERT INTO private.r2_image_deletions (public_url, status, requested_by) VALUES (%L, %L, %L)',
    (SELECT failure_url FROM r2_legacy_transfer_context),
    'pending',
    (SELECT requester_id FROM r2_legacy_transfer_context)
  ),
  'P0001',
  'forced transfer event failure',
  'a transfer audit failure aborts the legacy producer statement'
);
SELECT is(
  (
    SELECT
      (SELECT count(*) FROM private.r2_image_deletions
       WHERE public_url = context.failure_url)
      + (SELECT count(*) FROM private.r2_image_deletion_requests
         WHERE public_url = context.failure_url)
      + (SELECT count(*) FROM private.r2_image_deletion_legacy_transfers
         WHERE public_url = context.failure_url)
    FROM r2_legacy_transfer_context AS context
  ),
  0::bigint,
  'failed transfer rolls back the source row, queue row, and ledger row together'
);
DROP TRIGGER fail_r2_transfer_history_test
  ON private.r2_image_deletion_legacy_transfers;
DROP FUNCTION public.fail_r2_transfer_history_test();

ALTER TABLE private.r2_image_deletions
  DISABLE TRIGGER capture_pending_r2_image_deletions;
INSERT INTO private.r2_image_deletions (
  public_url,
  status,
  requested_by,
  requested_at,
  completed_at
)
SELECT
  completed_url,
  'completed',
  requester_id,
  legacy_requested_at,
  legacy_completed_at
FROM r2_legacy_transfer_context;
ALTER TABLE private.r2_image_deletions
  ENABLE TRIGGER capture_pending_r2_image_deletions;
SELECT lives_ok(
  'SELECT private.import_legacy_r2_image_deletions()',
  'the importer reconciles pre-existing completed requests'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM private.r2_image_deletions
    WHERE public_url = (SELECT completed_url FROM r2_legacy_transfer_context)
      AND status = 'completed'
  )
  AND EXISTS (
    SELECT 1
    FROM private.r2_image_deletion_requests AS deletion_request
    JOIN private.r2_image_deletion_legacy_transfers AS transfer_record
      ON transfer_record.request_id = deletion_request.request_id
    CROSS JOIN r2_legacy_transfer_context AS context
    WHERE deletion_request.public_url = context.completed_url
      AND deletion_request.status = 'completed'
      AND deletion_request.completed_at = context.legacy_completed_at
      AND transfer_record.outcome = 'legacy_completed'
      AND transfer_record.legacy_completed_at = context.legacy_completed_at
  ),
  'completed legacy tombstones transfer into the durable queue and remain non-reusable'
);

ALTER TABLE private.r2_image_deletions
  DISABLE TRIGGER capture_pending_r2_image_deletions;
INSERT INTO private.r2_image_deletions (
  public_url,
  status,
  requested_by,
  requested_at,
  completed_at
)
SELECT
  invalid_completed_url,
  'completed',
  requester_id,
  legacy_requested_at,
  NULL
FROM r2_legacy_transfer_context;
ALTER TABLE private.r2_image_deletions
  ENABLE TRIGGER capture_pending_r2_image_deletions;
SELECT throws_ok(
  'SELECT private.import_legacy_r2_image_deletions()',
  '55000',
  'Legacy R2 queue contains an unsupported state',
  'completed legacy requests without a completion timestamp block import'
);
SELECT ok(
  EXISTS (
    SELECT 1
    FROM private.r2_image_deletions
    WHERE public_url = (SELECT invalid_completed_url FROM r2_legacy_transfer_context)
      AND status = 'completed'
      AND completed_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM private.r2_image_deletion_requests
    WHERE public_url = (SELECT invalid_completed_url FROM r2_legacy_transfer_context)
  )
  AND NOT EXISTS (
    SELECT 1
    FROM private.r2_image_deletion_legacy_transfers
    WHERE public_url = (SELECT invalid_completed_url FROM r2_legacy_transfer_context)
  ),
  'blocked completed history remains untouched and is not assigned an invented time'
);

SELECT * FROM finish();
ROLLBACK;
