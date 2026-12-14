DO $r2_legacy_transfer$
DECLARE
  legacy_trigger record;
BEGIN
  IF pg_catalog.to_regprocedure('private.assert_nexa_profile_policy_contract()') IS NULL
    OR pg_catalog.to_regprocedure('private.import_legacy_r2_image_deletions()') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletions') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletion_requests') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletion_legacy_transfers') IS NULL
  THEN
    RAISE EXCEPTION 'The profile contract and both R2 queues must be installed first';
  END IF;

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
    RAISE EXCEPTION 'R2 finish lock order is not installed'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.has_table_privilege(
      'service_role', 'private.r2_image_deletions', 'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'service_role', 'private.r2_image_deletions', 'UPDATE'
    )
    OR pg_catalog.has_table_privilege(
      'authenticated', 'private.r2_image_deletions', 'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'authenticated', 'private.r2_image_deletions', 'UPDATE'
    )
    OR pg_catalog.has_table_privilege(
      'anon', 'private.r2_image_deletions', 'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'anon', 'private.r2_image_deletions', 'UPDATE'
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'public.begin_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'public.begin_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'public.begin_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'public.complete_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'public.complete_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'public.complete_r2_image_deletion(text)', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'anon',
      'public.begin_r2_image_deletion(text,uuid,text,boolean)',
      'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated',
      'public.begin_r2_image_deletion(text,uuid,text,boolean)',
      'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role',
      'public.begin_r2_image_deletion(text,uuid,text,boolean)',
      'EXECUTE'
    )
  THEN
    RAISE EXCEPTION 'Legacy R2 producers or workers must remain disabled'
      USING ERRCODE = '55000';
  END IF;

  PERFORM private.import_legacy_r2_image_deletions();

  IF EXISTS (
    SELECT 1
    FROM private.r2_image_deletions AS legacy_request
    WHERE legacy_request.status IN ('pending', 'completed')
      AND NOT EXISTS (
        SELECT 1
        FROM private.r2_image_deletion_legacy_transfers AS transfer_record
        WHERE transfer_record.public_url = legacy_request.public_url
          AND transfer_record.legacy_requested_by = legacy_request.requested_by
          AND transfer_record.legacy_requested_at = legacy_request.requested_at
      )
  ) THEN
    RAISE EXCEPTION 'R2 transfer postcondition failed; transaction will roll back'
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
  INTO legacy_trigger
  FROM pg_catalog.pg_trigger AS trigger_info
  WHERE trigger_info.tgrelid = 'private.r2_image_deletions'::regclass
    AND trigger_info.tgname = 'capture_pending_r2_image_deletions';

  IF NOT FOUND
    OR legacy_trigger.tgenabled <> 'O'
    OR legacy_trigger.tgisinternal
    OR legacy_trigger.tgtype <> 21
    OR legacy_trigger.tgfoid <>
      'private.capture_legacy_r2_image_deletion()'::regprocedure
    OR legacy_trigger.normalized_definition <>
      'createtriggercapture_pending_r2_image_deletionsafterinsertorupdateofstatusonprivate.r2_image_deletionsforeachrowexecutefunctionprivate.capture_legacy_r2_image_deletion()'
  THEN
    RAISE EXCEPTION 'R2 legacy capture trigger postcondition failed'
      USING ERRCODE = '55000';
  END IF;
END;
$r2_legacy_transfer$;
