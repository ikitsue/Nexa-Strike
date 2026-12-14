DO $preconditions$
BEGIN
  IF pg_catalog.to_regclass('public.users') IS NULL
    OR pg_catalog.to_regclass('auth.users') IS NULL
    OR pg_catalog.to_regclass('public.maps') IS NULL
    OR pg_catalog.to_regclass('public.utility_points') IS NULL
    OR pg_catalog.to_regclass('public.clips') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletions') IS NULL
  THEN
    RAISE EXCEPTION 'R2 deletion requires the profile, reference, and legacy deletion tables';
  END IF;

  IF pg_catalog.to_regprocedure('private.resolve_current_profile()') IS NULL
    OR pg_catalog.to_regprocedure('private.is_admin()') IS NULL
    OR pg_catalog.to_regprocedure('private.can_delete_r2_image(text)') IS NULL
    OR pg_catalog.to_regprocedure('public.complete_r2_image_deletion(text)') IS NULL
    OR pg_catalog.to_regprocedure('public.begin_r2_image_deletion(text,uuid,text,boolean)') IS NULL
    OR pg_catalog.to_regprocedure('public.consume_r2_upload_rate_limit()') IS NULL
  THEN
    RAISE EXCEPTION 'R2 deletion migration requires the reviewed legacy R2 functions';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'public'
      AND actual.table_name = 'users'
      AND actual.column_name = 'auth_user_id'
      AND actual.data_type = 'uuid'
  ) THEN
    RAISE EXCEPTION 'R2 deletion migration requires the Lot 1 Auth profile link';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'private'
      AND actual.table_name = 'r2_image_deletions'
      AND actual.column_name = 'public_url'
      AND actual.data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'private'
      AND actual.table_name = 'r2_image_deletions'
      AND actual.column_name = 'status'
      AND actual.data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'private'
      AND actual.table_name = 'r2_image_deletions'
      AND actual.column_name = 'requested_by'
      AND actual.data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS actual
    WHERE actual.table_schema = 'private'
      AND actual.table_name = 'r2_image_deletions'
      AND actual.column_name = 'requested_at'
      AND actual.data_type = 'timestamp with time zone'
  ) THEN
    RAISE EXCEPTION 'The legacy R2 deletion queue has an unexpected schema';
  END IF;
END;
$preconditions$;

CREATE TABLE private.r2_image_deletion_requests (
  request_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  public_url text NOT NULL UNIQUE CHECK (octet_length(public_url) <= 2048),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  requested_by_auth_user_id uuid NOT NULL,
  requested_by_profile_id integer,
  requested_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  next_attempt_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  lease_token uuid,
  lease_until timestamptz,
  completed_at timestamptz,
  last_error_code text
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_-]{1,64}$'),
  CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
    OR
    (status <> 'processing' AND lease_token IS NULL AND lease_until IS NULL)
  ),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

DO $legacy_queue_transfer$
BEGIN
  LOCK TABLE private.r2_image_deletions IN SHARE ROW EXCLUSIVE MODE;

  INSERT INTO private.r2_image_deletion_requests (
    public_url,
    status,
    requested_by_auth_user_id,
    requested_by_profile_id,
    requested_at,
    next_attempt_at
  )
  SELECT
    legacy_request.public_url,
    'pending',
    legacy_request.requested_by,
    linked_profile.id,
    legacy_request.requested_at,
    legacy_request.requested_at
  FROM private.r2_image_deletions AS legacy_request
  LEFT JOIN public.users AS linked_profile
    ON linked_profile.auth_user_id = legacy_request.requested_by
  WHERE legacy_request.status = 'pending'
  ON CONFLICT (public_url) DO NOTHING;
END;
$legacy_queue_transfer$;

ALTER TABLE private.r2_image_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.r2_image_deletion_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.r2_image_deletion_requests
  FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX r2_image_deletion_requests_ready_idx
  ON private.r2_image_deletion_requests (next_attempt_at, requested_at)
  WHERE status = 'pending';

CREATE INDEX r2_image_deletion_requests_expired_lease_idx
  ON private.r2_image_deletion_requests (lease_until)
  WHERE status = 'processing';

CREATE OR REPLACE FUNCTION private.is_r2_image_referenced(p_url text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.maps WHERE image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_in_image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_out_image_url = p_url)
    OR EXISTS (SELECT 1 FROM public.clips WHERE file_path = p_url)
    OR EXISTS (SELECT 1 FROM public.users WHERE profile_picture = p_url);
$function$;

ALTER FUNCTION private.is_r2_image_referenced(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_r2_image_referenced(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.can_delete_r2_image(p_url text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  resolution record;
  current_profile public.users%ROWTYPE;
  authenticated_user_id uuid := auth.uid();
BEGIN
  IF authenticated_user_id IS NULL
    OR p_url IS NULL
    OR octet_length(p_url) > 2048
    OR p_url !~ '^https://images\.nexa-strike\.com/(maps|utility-points|clips|legacy)/[A-Za-z0-9._~%/-]+\.(jpg|jpeg|png|gif|webp)$'
    OR p_url ~* '%(2e|2f|5c|00)'
  THEN
    RETURN false;
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RETURN false;
  END IF;

  SELECT *
  INTO current_profile
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR COALESCE(current_profile.banned, false) THEN
    RETURN false;
  END IF;

  RETURN current_profile.role = 'admin'
    OR p_url ~ (
      '^https://images\.nexa-strike\.com/clips/images/'
      || authenticated_user_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp)$'
    );
END;
$function$;

ALTER FUNCTION private.can_delete_r2_image(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_delete_r2_image(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.consume_r2_upload_rate_limit()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  authenticated_user_id uuid := auth.uid();
  resolution record;
  profile_is_banned boolean;
  current_count integer;
BEGIN
  IF authenticated_user_id IS NULL THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(user_profile.banned, false)
  INTO profile_is_banned
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR profile_is_banned THEN
    RAISE EXCEPTION 'A permitted authenticated profile is required'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.r2_upload_rate_limits AS current_limit (
    user_id,
    window_started_at,
    request_count
  )
  VALUES (authenticated_user_id, pg_catalog.now(), 1)
  ON CONFLICT (user_id) DO UPDATE
  SET
    window_started_at = CASE
      WHEN current_limit.window_started_at <= pg_catalog.now() - INTERVAL '1 hour'
        THEN pg_catalog.now()
      ELSE current_limit.window_started_at
    END,
    request_count = CASE
      WHEN current_limit.window_started_at <= pg_catalog.now() - INTERVAL '1 hour'
        THEN 1
      WHEN current_limit.request_count < 10
        THEN current_limit.request_count + 1
      ELSE 11
    END
  RETURNING request_count INTO current_count;

  RETURN current_count <= 10;
END;
$function$;

ALTER FUNCTION public.consume_r2_upload_rate_limit() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_r2_upload_rate_limit()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_r2_upload_rate_limit() TO authenticated;

CREATE OR REPLACE FUNCTION public.request_r2_image_deletion(p_url text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  authenticated_user_id uuid := auth.uid();
  resolution record;
  current_profile public.users%ROWTYPE;
  existing_request private.r2_image_deletion_requests%ROWTYPE;
  new_request_id uuid;
BEGIN
  IF authenticated_user_id IS NULL THEN
    RAISE EXCEPTION 'An authenticated user is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO resolution
  FROM private.resolve_current_profile();

  IF resolution.status <> 'resolved' THEN
    RAISE EXCEPTION 'A linked profile is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO current_profile
  FROM public.users AS user_profile
  WHERE user_profile.id = resolution.profile_id
    AND user_profile.auth_user_id = authenticated_user_id;

  IF NOT FOUND OR COALESCE(current_profile.banned, false) THEN
    RAISE EXCEPTION 'A permitted linked profile is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_url IS NULL
    OR octet_length(p_url) > 2048
    OR p_url !~ '^https://images\.nexa-strike\.com/(maps/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}|utility-points/([1-9][0-9]{0,8}/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}|line-images/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12})|clips/images/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}|legacy/(maps|utility-points|clips|users)/[A-Za-z0-9._~%/-]+)\.(jpg|jpeg|png|gif|webp)$'
    OR p_url ~* '%(2e|2f|5c|00)'
    OR substring(p_url FROM 'https://images\.nexa-strike\.com/(.*)') ~ '(^|/)\.{1,2}(/|$)'
  THEN
    RAISE EXCEPTION 'Invalid public image URL'
      USING ERRCODE = '22023';
  END IF;

  IF COALESCE(current_profile.banned, false)
    OR (
      current_profile.role <> 'admin'
      AND p_url !~ (
        '^https://images\.nexa-strike\.com/clips/images/'
        || authenticated_user_id::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|jpeg|png|gif|webp)$'
      )
    )
  THEN
    RAISE EXCEPTION 'Not authorized to delete this image'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_url, 0));

  IF EXISTS (
    SELECT 1
    FROM private.r2_image_deletions AS legacy_request
    WHERE legacy_request.public_url = p_url
      AND legacy_request.status = 'completed'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'completed', 'request_id', NULL);
  END IF;

  SELECT *
  INTO existing_request
  FROM private.r2_image_deletion_requests AS deletion_request
  WHERE deletion_request.public_url = p_url
  FOR UPDATE;

  IF FOUND AND existing_request.status = 'completed' THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'completed',
      'request_id', existing_request.request_id
    );
  END IF;

  IF FOUND AND existing_request.status IN ('pending', 'processing') THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', existing_request.status,
      'request_id', existing_request.request_id
    );
  END IF;

  IF private.is_r2_image_referenced(p_url) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'referenced', 'request_id', NULL);
  END IF;

  IF FOUND AND existing_request.status = 'failed' THEN
    UPDATE private.r2_image_deletion_requests
    SET
      status = 'pending',
      attempts = 0,
      next_attempt_at = pg_catalog.now(),
      completed_at = NULL,
      last_error_code = NULL,
      requested_by_auth_user_id = authenticated_user_id,
      requested_by_profile_id = current_profile.id,
      requested_at = pg_catalog.now()
    WHERE request_id = existing_request.request_id
    RETURNING request_id INTO new_request_id;
  ELSE
    INSERT INTO private.r2_image_deletion_requests (
      public_url,
      requested_by_auth_user_id,
      requested_by_profile_id
    )
    VALUES (p_url, authenticated_user_id, current_profile.id)
    RETURNING request_id INTO new_request_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object('status', 'pending', 'request_id', new_request_id);
END;
$function$;

ALTER FUNCTION public.request_r2_image_deletion(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_r2_image_deletion(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_r2_image_deletion_requests(p_limit integer DEFAULT 5)
RETURNS TABLE (
  request_id uuid,
  public_url text,
  lease_token uuid,
  attempt_number integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  candidate record;
  current_request private.r2_image_deletion_requests%ROWTYPE;
  claimed_token uuid;
  claimed_attempt integer;
  claim_limit integer := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 5);
  scan_budget integer;
  claimed_count integer := 0;
  eligibility_time timestamptz;
  lease_started_at timestamptz;
BEGIN
  scan_budget := LEAST(10 * claim_limit, 50);

  FOR candidate IN
    SELECT deletion_request.*
    FROM private.r2_image_deletion_requests AS deletion_request
    WHERE (
        deletion_request.status = 'pending'
        AND deletion_request.next_attempt_at <= pg_catalog.now()
      )
      OR (
        deletion_request.status = 'processing'
        AND deletion_request.lease_until <= pg_catalog.clock_timestamp()
      )
    ORDER BY deletion_request.next_attempt_at, deletion_request.requested_at
    LIMIT scan_budget
  LOOP
    EXIT WHEN claimed_count >= claim_limit;

    IF NOT pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(candidate.public_url, 0)
    ) THEN
      CONTINUE;
    END IF;

    SELECT deletion_request.*
    INTO current_request
    FROM private.r2_image_deletion_requests AS deletion_request
    WHERE deletion_request.request_id = candidate.request_id
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND
      OR current_request.public_url IS DISTINCT FROM candidate.public_url
      OR current_request.status IS DISTINCT FROM candidate.status
      OR current_request.lease_token IS DISTINCT FROM candidate.lease_token
      OR current_request.lease_until IS DISTINCT FROM candidate.lease_until
    THEN
      CONTINUE;
    END IF;

    eligibility_time := pg_catalog.clock_timestamp();
    IF NOT (
      (
        current_request.status = 'pending'
        AND current_request.next_attempt_at <= eligibility_time
      )
      OR (
        current_request.status = 'processing'
        AND current_request.lease_until <= eligibility_time
      )
    ) THEN
      CONTINUE;
    END IF;

    IF current_request.attempts >= 8 THEN
      UPDATE private.r2_image_deletion_requests AS deletion_request
      SET
        status = 'failed',
        lease_token = NULL,
        lease_until = NULL,
        completed_at = NULL,
        last_error_code = 'lease_expired'
      WHERE deletion_request.request_id = candidate.request_id;
      CONTINUE;
    END IF;

    IF private.is_r2_image_referenced(current_request.public_url) THEN
      UPDATE private.r2_image_deletion_requests AS deletion_request
      SET
        status = 'failed',
        lease_token = NULL,
        lease_until = NULL,
        completed_at = NULL,
        last_error_code = 'reference_detected'
      WHERE deletion_request.request_id = candidate.request_id;
      CONTINUE;
    END IF;

    lease_started_at := pg_catalog.clock_timestamp();
    claimed_token := pg_catalog.gen_random_uuid();
    UPDATE private.r2_image_deletion_requests
    SET
      status = 'processing',
      attempts = private.r2_image_deletion_requests.attempts + 1,
      lease_token = claimed_token,
      lease_until = lease_started_at + INTERVAL '3 minutes'
    WHERE private.r2_image_deletion_requests.request_id = candidate.request_id
    RETURNING attempts INTO claimed_attempt;

    request_id := candidate.request_id;
    public_url := current_request.public_url;
    lease_token := claimed_token;
    attempt_number := claimed_attempt;
    claimed_count := claimed_count + 1;
    RETURN NEXT;
  END LOOP;
END;
$function$;

ALTER FUNCTION public.claim_r2_image_deletion_requests(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_r2_image_deletion_requests(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_r2_image_deletion_requests(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.finish_r2_image_deletion_request(
  p_request_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_error_code text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  current_request private.r2_image_deletion_requests%ROWTYPE;
  observed_public_url text;
  lease_validation_time timestamptz;
  terminal_failure boolean;
BEGIN
  IF p_request_id IS NULL OR p_lease_token IS NULL OR p_succeeded IS NULL THEN
    RAISE EXCEPTION 'A request, lease, and result are required'
      USING ERRCODE = '22023';
  END IF;

  IF (p_succeeded AND p_error_code IS NOT NULL)
    OR (NOT p_succeeded AND (
      p_error_code IS NULL
      OR p_error_code !~ '^[a-z0-9_-]{1,64}$'
    ))
  THEN
    RAISE EXCEPTION 'Invalid deletion result'
      USING ERRCODE = '22023';
  END IF;

  SELECT deletion_request.public_url
  INTO observed_public_url
  FROM private.r2_image_deletion_requests AS deletion_request
  WHERE deletion_request.request_id = p_request_id;

  IF NOT FOUND THEN
    RETURN 'lease_lost';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(observed_public_url, 0)
  );

  SELECT *
  INTO current_request
  FROM private.r2_image_deletion_requests AS deletion_request
  WHERE deletion_request.request_id = p_request_id
  FOR UPDATE;

  IF NOT FOUND
    OR current_request.public_url IS DISTINCT FROM observed_public_url
    OR current_request.status IS DISTINCT FROM 'processing'
    OR current_request.lease_token IS DISTINCT FROM p_lease_token
    OR current_request.lease_until IS NULL
  THEN
    RETURN 'lease_lost';
  END IF;

  lease_validation_time := pg_catalog.clock_timestamp();
  IF current_request.lease_until <= lease_validation_time THEN
    RETURN 'lease_lost';
  END IF;

  IF p_succeeded THEN
    IF private.is_r2_image_referenced(current_request.public_url) THEN
      UPDATE private.r2_image_deletion_requests
      SET
        status = 'failed',
        lease_token = NULL,
        lease_until = NULL,
        last_error_code = 'reference_detected'
      WHERE request_id = p_request_id;
      RETURN 'failed';
    END IF;

    UPDATE private.r2_image_deletion_requests
    SET
      status = 'completed',
      lease_token = NULL,
      lease_until = NULL,
      completed_at = pg_catalog.now(),
      last_error_code = NULL
    WHERE request_id = p_request_id;

    UPDATE private.r2_image_deletions
    SET status = 'completed',
        completed_at = pg_catalog.now()
    WHERE public_url = current_request.public_url
      AND status = 'pending';

    RETURN 'completed';
  END IF;

  terminal_failure := current_request.attempts >= 8
    OR p_error_code IN ('invalid_request_url', 'reference_detected');
  UPDATE private.r2_image_deletion_requests
  SET
    status = CASE WHEN terminal_failure THEN 'failed' ELSE 'pending' END,
    next_attempt_at = CASE
      WHEN terminal_failure THEN next_attempt_at
      ELSE pg_catalog.now() + pg_catalog.make_interval(
        secs => LEAST(
          3600,
          30 * (2 ^ LEAST(current_request.attempts - 1, 7))::integer
        )
      )
    END,
    lease_token = NULL,
    lease_until = NULL,
    completed_at = NULL,
    last_error_code = p_error_code
  WHERE request_id = p_request_id;

  RETURN CASE WHEN terminal_failure THEN 'failed' ELSE 'retry_scheduled' END;
END;
$function$;

ALTER FUNCTION public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)
  TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_reference_to_deleting_r2_image()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  new_url text;
  old_url text;
BEGIN
  new_url := to_jsonb(NEW) ->> TG_ARGV[0];
  IF TG_OP = 'UPDATE' THEN
    old_url := to_jsonb(OLD) ->> TG_ARGV[0];
  END IF;

  IF new_url IS NOT NULL AND new_url IS DISTINCT FROM old_url THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new_url, 0));
    IF EXISTS (
      SELECT 1
      FROM private.r2_image_deletions AS legacy_request
      WHERE legacy_request.public_url = new_url
    ) OR EXISTS (
      SELECT 1
      FROM private.r2_image_deletion_requests AS deletion_request
      WHERE deletion_request.public_url = new_url
        AND deletion_request.status IN ('pending', 'processing', 'completed', 'failed')
    ) THEN
      RAISE EXCEPTION 'Image deletion is pending, failed, or already completed'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.prevent_reference_to_deleting_r2_image() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.prevent_reference_to_deleting_r2_image()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.begin_r2_image_deletion(p_url text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Use request_r2_image_deletion for durable image deletion'
    USING ERRCODE = '0A000';
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_r2_image_deletion(p_url text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Use the leased deletion worker to finalize image deletion'
    USING ERRCODE = '0A000';
END;
$function$;

CREATE OR REPLACE FUNCTION public.begin_r2_image_deletion(
  p_url text,
  p_user_id uuid,
  p_user_email text,
  p_object_exists boolean
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Client-supplied identity is not accepted for image deletion'
    USING ERRCODE = '0A000';
END;
$function$;

REVOKE ALL ON FUNCTION public.begin_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.begin_r2_image_deletion(text,uuid,text,boolean)
  FROM PUBLIC, anon, authenticated, service_role;
