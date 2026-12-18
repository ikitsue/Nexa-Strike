DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.users') IS NULL
    OR pg_catalog.to_regclass('auth.users') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletions') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletion_requests') IS NULL
    OR pg_catalog.to_regprocedure('private.handle_new_user()') IS NULL
    OR pg_catalog.to_regprocedure('private.guard_auth_user_id_link()') IS NULL
    OR pg_catalog.to_regprocedure('private.current_profile_is_active()') IS NULL
  THEN
    RAISE EXCEPTION 'Auth and both R2 deletion queues are required before correction';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'auth_user_id'
      AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletions'
      AND column_name = 'public_url'
      AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletions'
      AND column_name = 'status'
      AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletions'
      AND column_name = 'requested_by'
      AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletions'
      AND column_name = 'requested_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletions'
      AND column_name = 'completed_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'request_id'
      AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'public_url'
      AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'status'
      AND data_type = 'text'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'requested_by_auth_user_id'
      AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'requested_by_profile_id'
      AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'requested_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'attempts'
      AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'next_attempt_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'lease_token'
      AND data_type = 'uuid'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'lease_until'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'completed_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_requests'
      AND column_name = 'last_error_code'
      AND data_type = 'text'
  ) THEN
    RAISE EXCEPTION 'Auth or R2 deletion queues have an unexpected schema';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.r2_image_deletions
    WHERE public_url IS NULL
      OR requested_by IS NULL
      OR requested_at IS NULL
      OR status IS NULL
      OR status NOT IN ('pending', 'completed')
      OR octet_length(public_url) > 2048
      OR (status = 'completed' AND completed_at IS NULL)
  ) OR EXISTS (
    SELECT 1
    FROM private.r2_image_deletion_requests
    WHERE public_url IS NULL
      OR requested_by_auth_user_id IS NULL
      OR requested_at IS NULL
      OR attempts IS NULL
      OR next_attempt_at IS NULL
      OR status IS NULL
      OR status NOT IN ('pending', 'processing', 'completed', 'failed')
      OR octet_length(public_url) > 2048
      OR attempts NOT BETWEEN 0 AND 8
      OR ((status = 'completed') IS DISTINCT FROM (completed_at IS NOT NULL))
      OR (
        (status = 'processing' AND (lease_token IS NULL OR lease_until IS NULL))
        OR (
          status <> 'processing'
          AND (lease_token IS NOT NULL OR lease_until IS NOT NULL)
        )
      )
  ) THEN
    RAISE EXCEPTION 'R2 deletion queues contain unsupported states or URLs';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS unique_index
    WHERE unique_index.indrelid = 'public.users'::regclass
      AND unique_index.indisunique
      AND unique_index.indnkeyatts = 1
      AND unique_index.indnatts = 1
      AND pg_catalog.pg_get_indexdef(unique_index.indexrelid, 1, true) = 'auth_user_id'
      AND pg_catalog.regexp_replace(
        pg_catalog.pg_get_expr(unique_index.indpred, unique_index.indrelid),
        '[[:space:]()]',
        '',
        'g'
      ) = 'auth_user_idISNOTNULL'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS unique_index
    WHERE unique_index.indrelid = 'private.r2_image_deletions'::regclass
      AND unique_index.indisunique
      AND unique_index.indnkeyatts = 1
      AND unique_index.indnatts = 1
      AND pg_catalog.pg_get_indexdef(unique_index.indexrelid, 1, true) = 'public_url'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS unique_index
    WHERE unique_index.indrelid = 'private.r2_image_deletion_requests'::regclass
      AND unique_index.indisunique
      AND unique_index.indnkeyatts = 1
      AND unique_index.indnatts = 1
      AND pg_catalog.pg_get_indexdef(unique_index.indexrelid, 1, true) = 'public_url'
  ) THEN
    RAISE EXCEPTION 'Unique profile linkage and legacy URL keys are required for an idempotent transfer';
  END IF;
END;
$preflight$;

DO $provisioner_role$
DECLARE
  provisioner_role oid;
BEGIN
  SELECT oid
  INTO provisioner_role
  FROM pg_catalog.pg_roles
  WHERE rolname = 'nexa_strike_profile_provisioner';

  IF provisioner_role IS NULL THEN
    CREATE ROLE nexa_strike_profile_provisioner
      NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    SELECT oid
    INTO provisioner_role
    FROM pg_catalog.pg_roles
    WHERE rolname = 'nexa_strike_profile_provisioner';
  END IF;

  GRANT nexa_strike_profile_provisioner TO postgres
    WITH INHERIT FALSE, SET TRUE;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE oid = provisioner_role
      AND (
        rolsuper
        OR rolcreatedb
        OR rolcreaterole
        OR rolinherit
        OR rolcanlogin
        OR rolreplication
        OR rolbypassrls
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS membership
    WHERE (membership.roleid = provisioner_role OR membership.member = provisioner_role)
      AND NOT (
        membership.roleid = provisioner_role
        AND membership.member = 'postgres'::regrole
        AND (
          (
            membership.grantor = 'supabase_admin'::regrole
            AND membership.admin_option
            AND NOT membership.inherit_option
            AND NOT membership.set_option
          )
          OR (
            membership.grantor = 'postgres'::regrole
            AND NOT membership.admin_option
            AND NOT membership.inherit_option
            AND membership.set_option
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'The dedicated Auth profile provisioner role is not isolated';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS provisioner_function
    WHERE provisioner_function.proowner = provisioner_role
      AND provisioner_function.oid <> 'private.handle_new_user()'::regprocedure
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS provisioner_object
    WHERE provisioner_object.relowner = provisioner_role
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.pg_namespace AS provisioner_schema
    WHERE provisioner_schema.nspowner = provisioner_role
  ) THEN
    RAISE EXCEPTION 'The Auth profile provisioner role owns unexpected database objects';
  END IF;
END;
$provisioner_role$;

CREATE TABLE IF NOT EXISTS private.r2_image_deletion_legacy_transfers (
  public_url text PRIMARY KEY,
  legacy_requested_by uuid NOT NULL,
  legacy_requested_at timestamptz NOT NULL,
  request_id uuid NOT NULL
    REFERENCES private.r2_image_deletion_requests (request_id) ON DELETE RESTRICT,
  outcome text NOT NULL
    CHECK (outcome IN (
      'inserted',
      'reactivated_failed',
      'already_pending',
      'already_processing',
      'already_completed',
      'legacy_completed'
    )),
  previous_status text
    CHECK (previous_status IS NULL OR previous_status IN ('pending', 'processing', 'completed', 'failed')),
  previous_attempts integer
    CHECK (previous_attempts IS NULL OR previous_attempts BETWEEN 0 AND 8),
  previous_requested_at timestamptz,
  previous_next_attempt_at timestamptz,
  previous_lease_token uuid,
  previous_lease_until timestamptz,
  previous_completed_at timestamptz,
  previous_error_code text,
  legacy_completed_at timestamptz,
  transferred_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE private.r2_image_deletion_legacy_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.r2_image_deletion_legacy_transfers FORCE ROW LEVEL SECURITY;
ALTER TABLE private.r2_image_deletion_legacy_transfers
  ADD COLUMN IF NOT EXISTS previous_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS legacy_completed_at timestamptz;
ALTER TABLE private.r2_image_deletion_legacy_transfers
  DROP CONSTRAINT IF EXISTS r2_image_deletion_legacy_transfers_outcome_check;
ALTER TABLE private.r2_image_deletion_legacy_transfers
  ADD CONSTRAINT r2_image_deletion_legacy_transfers_outcome_check
  CHECK (outcome IN (
    'inserted',
    'reactivated_failed',
    'already_pending',
    'already_processing',
    'already_completed',
    'legacy_completed'
  ));
REVOKE ALL ON TABLE private.r2_image_deletion_legacy_transfers
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.assert_nexa_profile_policy_contract()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  mismatch text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('users'),
        ('maps'),
        ('utility_points'),
        ('suggestions'),
        ('clips'),
        ('comments')
    ) AS expected_table(table_name)
    LEFT JOIN pg_catalog.pg_class AS relation
      ON relation.relnamespace = 'public'::regnamespace
     AND relation.relname = expected_table.table_name
    WHERE relation.oid IS NULL
      OR relation.relkind NOT IN ('r', 'p')
      OR NOT relation.relrowsecurity
      OR NOT relation.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Profile policy contract requires all six public tables with forced RLS';
  END IF;

  CREATE TEMP TABLE nexa_expected_users (
    id integer,
    email text,
    auth_user_id uuid,
    role varchar(50),
    banned boolean,
    ban_reason text,
    banned_at timestamptz
  ) ON COMMIT DROP;
  CREATE TEMP TABLE nexa_expected_maps (id integer) ON COMMIT DROP;
  CREATE TEMP TABLE nexa_expected_utility_points (id integer, user_id integer) ON COMMIT DROP;
  CREATE TEMP TABLE nexa_expected_suggestions (
    id integer,
    user_id integer,
    status varchar(50)
  ) ON COMMIT DROP;
  CREATE TEMP TABLE nexa_expected_clips (id integer, user_id integer) ON COMMIT DROP;
  CREATE TEMP TABLE nexa_expected_comments (id integer, user_id integer) ON COMMIT DROP;

  CREATE POLICY "admins can select all users"
    ON pg_temp.nexa_expected_users FOR SELECT TO authenticated
    USING ((SELECT private.is_admin()));
  CREATE POLICY "users can select own row"
    ON pg_temp.nexa_expected_users FOR SELECT TO authenticated
    USING (id = (SELECT private.current_profile_id()) OR (SELECT private.is_admin()));
  CREATE POLICY "insert linked own user"
    ON pg_temp.nexa_expected_users FOR INSERT TO authenticated
    WITH CHECK (
      auth_user_id = (SELECT auth.uid())
      AND role = 'user'
      AND COALESCE(banned, false) = false
    );
  CREATE POLICY "users can update own row or admin"
    ON pg_temp.nexa_expected_users FOR UPDATE TO authenticated
    USING (
      (
        id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    )
    WITH CHECK (
      (
        id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "users can delete own row or admin"
    ON pg_temp.nexa_expected_users FOR DELETE TO authenticated
    USING (
      (
        id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "auth profile provisioner select"
    ON pg_temp.nexa_expected_users FOR SELECT TO nexa_strike_profile_provisioner
    USING (
      auth_user_id = NULLIF(
        pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true),
        ''
      )::uuid
    );
  CREATE POLICY "auth profile provisioner insert"
    ON pg_temp.nexa_expected_users FOR INSERT TO nexa_strike_profile_provisioner
    WITH CHECK (
      auth_user_id = NULLIF(
        pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true),
        ''
      )::uuid
      AND role = 'user'
      AND COALESCE(banned, false) = false
      AND ban_reason IS NULL
      AND banned_at IS NULL
    );

  CREATE POLICY "public select maps"
    ON pg_temp.nexa_expected_maps FOR SELECT TO anon, authenticated
    USING (true);
  CREATE POLICY "admins insert maps"
    ON pg_temp.nexa_expected_maps FOR INSERT TO authenticated
    WITH CHECK ((SELECT private.is_admin()));
  CREATE POLICY "admins update maps"
    ON pg_temp.nexa_expected_maps FOR UPDATE TO authenticated
    USING ((SELECT private.is_admin()))
    WITH CHECK ((SELECT private.is_admin()));
  CREATE POLICY "admins delete maps"
    ON pg_temp.nexa_expected_maps FOR DELETE TO authenticated
    USING ((SELECT private.is_admin()));

  CREATE POLICY "public select utility_points"
    ON pg_temp.nexa_expected_utility_points FOR SELECT TO anon, authenticated
    USING (true);
  CREATE POLICY "admins insert utility_points"
    ON pg_temp.nexa_expected_utility_points FOR INSERT TO authenticated
    WITH CHECK ((SELECT private.is_admin()));
  CREATE POLICY "admins update utility_points"
    ON pg_temp.nexa_expected_utility_points FOR UPDATE TO authenticated
    USING ((SELECT private.is_admin()))
    WITH CHECK ((SELECT private.is_admin()));
  CREATE POLICY "admins delete utility_points"
    ON pg_temp.nexa_expected_utility_points FOR DELETE TO authenticated
    USING ((SELECT private.is_admin()));

  CREATE POLICY "public select suggestions"
    ON pg_temp.nexa_expected_suggestions FOR SELECT TO anon, authenticated
    USING (true);
  CREATE POLICY "insert own suggestion"
    ON pg_temp.nexa_expected_suggestions FOR INSERT TO authenticated
    WITH CHECK (
      user_id = (SELECT private.current_profile_id())
      AND status = 'pending'
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "update suggestion owner or admin"
    ON pg_temp.nexa_expected_suggestions FOR UPDATE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    )
    WITH CHECK (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "delete suggestion owner or admin"
    ON pg_temp.nexa_expected_suggestions FOR DELETE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );

  CREATE POLICY "public select clips"
    ON pg_temp.nexa_expected_clips FOR SELECT TO anon, authenticated
    USING (true);
  CREATE POLICY "insert own clip"
    ON pg_temp.nexa_expected_clips FOR INSERT TO authenticated
    WITH CHECK (
      user_id = (SELECT private.current_profile_id())
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "update clip owner or admin"
    ON pg_temp.nexa_expected_clips FOR UPDATE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    )
    WITH CHECK (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "delete clip owner or admin"
    ON pg_temp.nexa_expected_clips FOR DELETE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );

  CREATE POLICY "public select comments"
    ON pg_temp.nexa_expected_comments FOR SELECT TO anon, authenticated
    USING (true);
  CREATE POLICY "insert own comment"
    ON pg_temp.nexa_expected_comments FOR INSERT TO authenticated
    WITH CHECK (
      user_id = (SELECT private.current_profile_id())
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "update comment owner or admin"
    ON pg_temp.nexa_expected_comments FOR UPDATE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    )
    WITH CHECK (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );
  CREATE POLICY "delete comment owner or admin"
    ON pg_temp.nexa_expected_comments FOR DELETE TO authenticated
    USING (
      (
        user_id = (SELECT private.current_profile_id())
        OR (SELECT private.is_admin())
      )
      AND (SELECT private.current_profile_is_active())
    );

  WITH table_map(actual_table, expected_table) AS (
    VALUES
      ('users', 'nexa_expected_users'),
      ('maps', 'nexa_expected_maps'),
      ('utility_points', 'nexa_expected_utility_points'),
      ('suggestions', 'nexa_expected_suggestions'),
      ('clips', 'nexa_expected_clips'),
      ('comments', 'nexa_expected_comments')
  ),
  actual AS (
    SELECT
      policy.tablename AS table_name,
      policy.policyname,
      policy.cmd,
      policy.permissive,
      policy.roles,
      policy.qual,
      policy.with_check
    FROM pg_catalog.pg_policies AS policy
    WHERE policy.schemaname = 'public'
      AND policy.tablename IN (
        'users', 'maps', 'utility_points', 'suggestions', 'clips', 'comments'
      )
  ),
  expected AS (
    SELECT
      table_map.actual_table AS table_name,
      policy.policyname,
      policy.cmd,
      policy.permissive,
      policy.roles,
      policy.qual,
      policy.with_check
    FROM pg_catalog.pg_policies AS policy
    JOIN table_map
      ON table_map.expected_table = policy.tablename
    WHERE policy.schemaname = (
      SELECT namespace.nspname
      FROM pg_catalog.pg_namespace AS namespace
      WHERE namespace.oid = pg_catalog.pg_my_temp_schema()
    )
  )
  SELECT COALESCE(
    actual.table_name || '.' || actual.policyname,
    expected.table_name || '.' || expected.policyname
  )
  INTO mismatch
  FROM actual
  FULL JOIN expected
    ON expected.table_name = actual.table_name
   AND expected.policyname = actual.policyname
  WHERE actual.policyname IS NULL
     OR expected.policyname IS NULL
     OR actual.cmd IS DISTINCT FROM expected.cmd
     OR actual.permissive IS DISTINCT FROM expected.permissive
     OR actual.roles IS DISTINCT FROM expected.roles
     OR actual.qual IS DISTINCT FROM expected.qual
     OR actual.with_check IS DISTINCT FROM expected.with_check
  LIMIT 1;

  DROP TABLE pg_temp.nexa_expected_users;
  DROP TABLE pg_temp.nexa_expected_maps;
  DROP TABLE pg_temp.nexa_expected_utility_points;
  DROP TABLE pg_temp.nexa_expected_suggestions;
  DROP TABLE pg_temp.nexa_expected_clips;
  DROP TABLE pg_temp.nexa_expected_comments;

  IF mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'Profile policy contract drift detected at %', mismatch
      USING ERRCODE = '55000';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.assert_nexa_profile_policy_contract()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.transfer_legacy_r2_image_deletion(
  p_url text,
  p_requested_by uuid,
  p_requested_at timestamptz,
  p_legacy_status text,
  p_legacy_completed_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  transfer_record private.r2_image_deletion_legacy_transfers%ROWTYPE;
  deletion_request private.r2_image_deletion_requests%ROWTYPE;
  linked_profile_id integer;
  transfer_outcome text;
  transferred_request_id uuid;
  has_existing_request boolean;
  should_snapshot boolean;
BEGIN
  IF p_url IS NULL
    OR p_requested_by IS NULL
    OR p_requested_at IS NULL
    OR p_legacy_status IS NULL
    OR p_legacy_status NOT IN ('pending', 'completed')
    OR (p_legacy_status = 'completed' AND p_legacy_completed_at IS NULL)
  THEN
    RAISE EXCEPTION 'Legacy R2 request identity is incomplete'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_url, 0)
  );

  SELECT *
  INTO transfer_record
  FROM private.r2_image_deletion_legacy_transfers
  WHERE public_url = p_url
  FOR UPDATE;

  IF FOUND THEN
    IF transfer_record.legacy_requested_by IS DISTINCT FROM p_requested_by
      OR transfer_record.legacy_requested_at IS DISTINCT FROM p_requested_at
    THEN
      RAISE EXCEPTION 'Legacy R2 transfer source changed after reconciliation'
        USING ERRCODE = '55000';
    END IF;

    IF p_legacy_status = 'completed'
      AND transfer_record.outcome <> 'legacy_completed'
    THEN
      SELECT *
      INTO deletion_request
      FROM private.r2_image_deletion_requests
      WHERE request_id = transfer_record.request_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Transferred R2 request is missing from the durable queue'
          USING ERRCODE = '55000';
      END IF;

      UPDATE private.r2_image_deletion_requests
      SET
        status = 'completed',
        lease_token = NULL,
        lease_until = NULL,
        completed_at = CASE
          WHEN deletion_request.status = 'completed'
            THEN deletion_request.completed_at
          ELSE p_legacy_completed_at
        END,
        last_error_code = NULL,
        requested_at = LEAST(deletion_request.requested_at, p_requested_at)
      WHERE request_id = deletion_request.request_id;

      UPDATE private.r2_image_deletion_legacy_transfers
      SET
        outcome = 'legacy_completed',
        legacy_completed_at = p_legacy_completed_at,
        previous_status = COALESCE(previous_status, deletion_request.status),
        previous_attempts = COALESCE(previous_attempts, deletion_request.attempts),
        previous_requested_at = COALESCE(previous_requested_at, deletion_request.requested_at),
        previous_next_attempt_at = COALESCE(
          previous_next_attempt_at,
          deletion_request.next_attempt_at
        ),
        previous_lease_token = COALESCE(previous_lease_token, deletion_request.lease_token),
        previous_lease_until = COALESCE(previous_lease_until, deletion_request.lease_until),
        previous_completed_at = COALESCE(
          previous_completed_at,
          deletion_request.completed_at
        ),
        previous_error_code = COALESCE(previous_error_code, deletion_request.last_error_code)
      WHERE public_url = p_url;
    END IF;

    RETURN transfer_record.request_id;
  END IF;

  SELECT *
  INTO deletion_request
  FROM private.r2_image_deletion_requests
  WHERE public_url = p_url
  FOR UPDATE;

  has_existing_request := FOUND;
  IF p_legacy_status = 'completed' THEN
    IF has_existing_request THEN
      transferred_request_id := deletion_request.request_id;
      UPDATE private.r2_image_deletion_requests
      SET
        status = 'completed',
        lease_token = NULL,
        lease_until = NULL,
        completed_at = CASE
          WHEN deletion_request.status = 'completed'
            THEN deletion_request.completed_at
          ELSE p_legacy_completed_at
        END,
        last_error_code = NULL,
        requested_at = LEAST(deletion_request.requested_at, p_requested_at)
      WHERE request_id = deletion_request.request_id;
    ELSE
      SELECT profile.id
      INTO linked_profile_id
      FROM public.users AS profile
      WHERE profile.auth_user_id = p_requested_by;

      INSERT INTO private.r2_image_deletion_requests (
        public_url,
        status,
        requested_by_auth_user_id,
        requested_by_profile_id,
        requested_at,
        next_attempt_at,
        completed_at
      )
      VALUES (
        p_url,
        'completed',
        p_requested_by,
        linked_profile_id,
        p_requested_at,
        p_requested_at,
        p_legacy_completed_at
      )
      RETURNING request_id INTO transferred_request_id;
    END IF;
    transfer_outcome := 'legacy_completed';
  ELSIF has_existing_request THEN
    transferred_request_id := deletion_request.request_id;
    CASE deletion_request.status
      WHEN 'failed' THEN
        transfer_outcome := 'reactivated_failed';
        UPDATE private.r2_image_deletion_requests
        SET
          status = 'pending',
          attempts = 0,
          next_attempt_at = pg_catalog.now(),
          lease_token = NULL,
          lease_until = NULL,
          completed_at = NULL,
          last_error_code = NULL,
          requested_at = LEAST(requested_at, p_requested_at)
        WHERE request_id = deletion_request.request_id;
      WHEN 'pending' THEN
        transfer_outcome := 'already_pending';
      WHEN 'processing' THEN
        transfer_outcome := 'already_processing';
      WHEN 'completed' THEN
        transfer_outcome := 'already_completed';
      ELSE
        RAISE EXCEPTION 'Durable R2 request has an unsupported status'
          USING ERRCODE = '55000';
    END CASE;
  ELSE
    SELECT profile.id
    INTO linked_profile_id
    FROM public.users AS profile
    WHERE profile.auth_user_id = p_requested_by;

    INSERT INTO private.r2_image_deletion_requests (
      public_url,
      requested_by_auth_user_id,
      requested_by_profile_id,
      requested_at,
      next_attempt_at
    )
    VALUES (
      p_url,
      p_requested_by,
      linked_profile_id,
      p_requested_at,
      p_requested_at
    )
    RETURNING request_id INTO transferred_request_id;
    transfer_outcome := 'inserted';
  END IF;

  should_snapshot := transfer_outcome = 'reactivated_failed'
    OR (has_existing_request AND p_legacy_status = 'completed');

  INSERT INTO private.r2_image_deletion_legacy_transfers (
    public_url,
    legacy_requested_by,
    legacy_requested_at,
    request_id,
    outcome,
    previous_status,
    previous_attempts,
    previous_requested_at,
    previous_next_attempt_at,
    previous_lease_token,
    previous_lease_until,
    previous_completed_at,
    previous_error_code,
    legacy_completed_at
  )
  VALUES (
    p_url,
    p_requested_by,
    p_requested_at,
    transferred_request_id,
    transfer_outcome,
    CASE WHEN should_snapshot THEN deletion_request.status END,
    CASE WHEN should_snapshot THEN deletion_request.attempts END,
    CASE WHEN should_snapshot THEN deletion_request.requested_at END,
    CASE WHEN should_snapshot THEN deletion_request.next_attempt_at END,
    CASE WHEN should_snapshot THEN deletion_request.lease_token END,
    CASE WHEN should_snapshot THEN deletion_request.lease_until END,
    CASE WHEN should_snapshot THEN deletion_request.completed_at END,
    CASE WHEN should_snapshot THEN deletion_request.last_error_code END,
    CASE WHEN p_legacy_status = 'completed' THEN p_legacy_completed_at END
  );

  RETURN transferred_request_id;
END;
$function$;

ALTER FUNCTION private.transfer_legacy_r2_image_deletion(
  text, uuid, timestamptz, text, timestamptz
)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.transfer_legacy_r2_image_deletion(
  text, uuid, timestamptz, text, timestamptz
)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.capture_legacy_r2_image_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_TABLE_SCHEMA <> 'private'
    OR TG_TABLE_NAME <> 'r2_image_deletions'
    OR TG_WHEN <> 'AFTER'
    OR TG_LEVEL <> 'ROW'
  THEN
    RAISE EXCEPTION 'Invalid legacy R2 capture trigger context'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.status IN ('pending', 'completed') THEN
    PERFORM private.transfer_legacy_r2_image_deletion(
      NEW.public_url,
      NEW.requested_by,
      NEW.requested_at,
      NEW.status,
      NEW.completed_at
    );
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.capture_legacy_r2_image_deletion() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.capture_legacy_r2_image_deletion()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.import_legacy_r2_image_deletions()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  legacy_request record;
  imported_count bigint := 0;
  existing_trigger record;
  expected_trigger_definition text :=
    'createtriggercapture_pending_r2_image_deletionsafterinsertorupdateofstatusonprivate.r2_image_deletionsforeachrowexecutefunctionprivate.capture_legacy_r2_image_deletion()';
BEGIN
  LOCK TABLE private.r2_image_deletions IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1
    FROM private.r2_image_deletions
    WHERE status IS NULL
      OR status NOT IN ('pending', 'completed')
      OR (status = 'completed' AND completed_at IS NULL)
  ) THEN
    RAISE EXCEPTION 'Legacy R2 queue contains an unsupported state'
      USING ERRCODE = '55000';
  END IF;

  FOR legacy_request IN
    SELECT public_url, requested_by, requested_at, status, completed_at
    FROM private.r2_image_deletions
    WHERE status IN ('pending', 'completed')
    ORDER BY requested_at, public_url
    FOR UPDATE
  LOOP
    PERFORM private.transfer_legacy_r2_image_deletion(
      legacy_request.public_url,
      legacy_request.requested_by,
      legacy_request.requested_at,
      legacy_request.status,
      legacy_request.completed_at
    );
    imported_count := imported_count + 1;
  END LOOP;

  SELECT
    trigger_info.tgfoid,
    trigger_info.tgenabled,
    trigger_info.tgisinternal,
    trigger_info.tgtype,
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
      '[[:space:]"]',
      '',
      'g'
    ) AS normalized_definition
  INTO existing_trigger
  FROM pg_catalog.pg_trigger AS trigger_info
  WHERE trigger_info.tgrelid = 'private.r2_image_deletions'::regclass
    AND trigger_info.tgname = 'capture_pending_r2_image_deletions';

  IF FOUND THEN
    IF existing_trigger.tgfoid <> 'private.capture_legacy_r2_image_deletion()'::regprocedure
      OR existing_trigger.tgenabled <> 'O'
      OR existing_trigger.tgisinternal
      OR existing_trigger.tgtype <> 21
      OR existing_trigger.normalized_definition <> expected_trigger_definition
    THEN
      RAISE EXCEPTION 'Legacy R2 capture trigger has an unexpected definition'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    EXECUTE
      'CREATE TRIGGER capture_pending_r2_image_deletions
       AFTER INSERT OR UPDATE OF status ON private.r2_image_deletions
       FOR EACH ROW
       EXECUTE FUNCTION private.capture_legacy_r2_image_deletion()';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM private.r2_image_deletions AS legacy_request_row
    WHERE legacy_request_row.status IN ('pending', 'completed')
      AND NOT EXISTS (
        SELECT 1
        FROM private.r2_image_deletion_legacy_transfers AS transfer_record
        WHERE transfer_record.public_url = legacy_request_row.public_url
          AND transfer_record.legacy_requested_by = legacy_request_row.requested_by
          AND transfer_record.legacy_requested_at = legacy_request_row.requested_at
      )
  ) THEN
    RAISE EXCEPTION 'Legacy R2 transfer did not reconcile every request'
      USING ERRCODE = '55000';
  END IF;

  RETURN imported_count;
END;
$function$;

ALTER FUNCTION private.import_legacy_r2_image_deletions() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.import_legacy_r2_image_deletions()
  FROM PUBLIC, anon, authenticated, service_role;

DO $auth_provisioner$
DECLARE
  auth_trigger record;
  guard_trigger record;
  existing_trigger record;
  expected_auth_trigger_definition text :=
    'createtriggeron_auth_user_createdafterinsertonauth.usersforeachrowexecutefunctionprivate.handle_new_user()';
  expected_guard_trigger_definition text :=
    'createtriggerguard_auth_user_id_linkbeforeinsertorupdateofauth_user_idonpublic.usersforeachrowexecutefunctionprivate.guard_auth_user_id_link()';
  expected_trigger_definition text :=
    'createtriggerauth_profile_provisioning_contextbeforeinsertonpublic.usersforeachrowexecutefunctionprivate.set_auth_profile_provisioning_context()';
  users_sequence text;
BEGIN
  IF pg_catalog.to_regclass('public.users') IS NULL
    OR pg_catalog.to_regclass('auth.users') IS NULL
    OR pg_catalog.to_regprocedure('private.handle_new_user()') IS NULL
    OR pg_catalog.to_regprocedure('private.guard_auth_user_id_link()') IS NULL
  THEN
    RAISE EXCEPTION 'The Auth profile provisioner and application profile table are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS provisioner
    JOIN pg_catalog.pg_language AS language
      ON language.oid = provisioner.prolang
    WHERE provisioner.oid = 'private.handle_new_user()'::regprocedure
      AND provisioner.prosecdef
      AND provisioner.proconfig @> ARRAY['search_path=""']::text[]
      AND language.lanname = 'plpgsql'
      AND provisioner.proowner IN (
        'postgres'::regrole,
        'nexa_strike_profile_provisioner'::regrole
      )
  ) THEN
    RAISE EXCEPTION 'The Auth profile provisioner has an unexpected owner or execution context';
  END IF;

  SELECT
    trigger_info.tgfoid,
    trigger_info.tgenabled,
    trigger_info.tgisinternal,
    trigger_info.tgtype,
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
      '[[:space:]"]',
      '',
      'g'
    ) AS normalized_definition
  INTO auth_trigger
  FROM pg_catalog.pg_trigger AS trigger_info
  WHERE trigger_info.tgrelid = 'auth.users'::regclass
    AND trigger_info.tgname = 'on_auth_user_created';

  IF NOT FOUND
    OR auth_trigger.tgfoid <> 'private.handle_new_user()'::regprocedure
    OR auth_trigger.tgenabled <> 'O'
    OR auth_trigger.tgisinternal
    OR auth_trigger.tgtype <> 5
    OR auth_trigger.normalized_definition <> expected_auth_trigger_definition
  THEN
    RAISE EXCEPTION 'The enabled Auth insert trigger must use the expected provisioning definition';
  END IF;

  GRANT USAGE ON SCHEMA public, private TO nexa_strike_profile_provisioner;
  GRANT CREATE ON SCHEMA private TO nexa_strike_profile_provisioner;
  GRANT INSERT (auth_user_id, email, username, role, banned, ban_reason, banned_at),
        SELECT (id, username, auth_user_id)
    ON TABLE public.users
    TO nexa_strike_profile_provisioner;

  users_sequence := pg_catalog.pg_get_serial_sequence('public.users', 'id');
  IF users_sequence IS NULL THEN
    RAISE EXCEPTION 'public.users.id must have a generated sequence for Auth provisioning';
  END IF;
  EXECUTE pg_catalog.format(
    'GRANT USAGE ON SEQUENCE %s TO nexa_strike_profile_provisioner',
    users_sequence::regclass
  );
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policy AS policy
    WHERE policy.polrelid = 'public.users'::regclass
      AND policy.polname = 'auth profile provisioner select'
  ) THEN
    CREATE POLICY "auth profile provisioner select"
      ON public.users FOR SELECT TO nexa_strike_profile_provisioner
      USING (
        auth_user_id = NULLIF(
          pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true),
          ''
        )::uuid
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policy AS policy
    WHERE policy.polrelid = 'public.users'::regclass
      AND policy.polname = 'auth profile provisioner insert'
  ) THEN
    CREATE POLICY "auth profile provisioner insert"
      ON public.users FOR INSERT TO nexa_strike_profile_provisioner
      WITH CHECK (
        auth_user_id = NULLIF(
          pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true),
          ''
        )::uuid
        AND role = 'user'
        AND COALESCE(banned, false) = false
        AND ban_reason IS NULL
        AND banned_at IS NULL
      );
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION private.guard_auth_user_id_link()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = ''
    AS $function$
    BEGIN
      IF TG_OP = 'INSERT' AND NEW.auth_user_id IS NOT NULL THEN
        IF current_user <> 'nexa_strike_profile_provisioner'
          OR TG_RELID <> 'public.users'::regclass
          OR TG_WHEN <> 'BEFORE'
          OR TG_LEVEL <> 'ROW'
        THEN
          RAISE EXCEPTION 'Only the dedicated Auth profile provisioner may create links'
            USING ERRCODE = '42501';
        END IF;
      ELSIF TG_OP = 'UPDATE'
        AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
        AND NEW.auth_user_id IS NOT NULL
      THEN
        RAISE EXCEPTION 'Existing Auth profile links cannot be reassigned'
          USING ERRCODE = '42501';
      END IF;

      RETURN NEW;
    END;
    $function$;
  $definition$;
  ALTER FUNCTION private.guard_auth_user_id_link() OWNER TO postgres;
  REVOKE ALL ON FUNCTION private.guard_auth_user_id_link()
    FROM PUBLIC, anon, authenticated, service_role;

  SELECT
    trigger_info.tgfoid,
    trigger_info.tgenabled,
    trigger_info.tgisinternal,
    trigger_info.tgtype,
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
      '[[:space:]"]',
      '',
      'g'
    ) AS normalized_definition
  INTO guard_trigger
  FROM pg_catalog.pg_trigger AS trigger_info
  WHERE trigger_info.tgrelid = 'public.users'::regclass
    AND trigger_info.tgname = 'guard_auth_user_id_link';

  IF FOUND THEN
    IF guard_trigger.tgfoid <> 'private.guard_auth_user_id_link()'::regprocedure
      OR guard_trigger.tgenabled <> 'O'
      OR guard_trigger.tgisinternal
      OR guard_trigger.tgtype <> 23
      OR guard_trigger.normalized_definition <> expected_guard_trigger_definition
    THEN
      RAISE EXCEPTION 'Auth profile link guard trigger has an unexpected definition'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    CREATE TRIGGER guard_auth_user_id_link
      BEFORE INSERT OR UPDATE OF auth_user_id ON public.users
      FOR EACH ROW
      EXECUTE FUNCTION private.guard_auth_user_id_link();
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION private.set_auth_profile_provisioning_context()
    RETURNS trigger
    LANGUAGE plpgsql
    SET search_path = ''
    AS $function$
    BEGIN
      IF TG_OP = 'INSERT'
        AND TG_RELID = 'public.users'::regclass
        AND current_user = 'nexa_strike_profile_provisioner'
        AND NEW.auth_user_id IS NOT NULL
      THEN
        PERFORM pg_catalog.set_config(
          'nexastrike.auth_profile_provisioning_uid',
          NEW.auth_user_id::text,
          true
        );
      END IF;

      RETURN NEW;
    END;
    $function$;
  $definition$;
  ALTER FUNCTION private.set_auth_profile_provisioning_context() OWNER TO postgres;
  REVOKE ALL ON FUNCTION private.set_auth_profile_provisioning_context()
    FROM PUBLIC, anon, authenticated, service_role;

  SELECT
    trigger_info.tgfoid,
    trigger_info.tgenabled,
    trigger_info.tgisinternal,
    trigger_info.tgtype,
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.pg_get_triggerdef(trigger_info.oid)),
      '[[:space:]"]',
      '',
      'g'
    ) AS normalized_definition
  INTO existing_trigger
  FROM pg_catalog.pg_trigger AS trigger_info
  WHERE trigger_info.tgrelid = 'public.users'::regclass
    AND trigger_info.tgname = 'auth_profile_provisioning_context';

  IF FOUND THEN
    IF existing_trigger.tgfoid <> 'private.set_auth_profile_provisioning_context()'::regprocedure
      OR existing_trigger.tgenabled <> 'O'
      OR existing_trigger.tgisinternal
      OR existing_trigger.tgtype <> 7
      OR existing_trigger.normalized_definition <> expected_trigger_definition
    THEN
      RAISE EXCEPTION 'Auth profile provisioning context trigger has an unexpected definition'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    CREATE TRIGGER auth_profile_provisioning_context
      BEFORE INSERT ON public.users
      FOR EACH ROW
      EXECUTE FUNCTION private.set_auth_profile_provisioning_context();
  END IF;

  REVOKE ALL ON FUNCTION private.handle_new_user()
    FROM PUBLIC, anon, authenticated, service_role;
  ALTER FUNCTION private.handle_new_user() OWNER TO nexa_strike_profile_provisioner;
  REVOKE CREATE ON SCHEMA private FROM nexa_strike_profile_provisioner;

  PERFORM private.assert_nexa_profile_policy_contract();
END;
$auth_provisioner$;

DO $r2_legacy_import$
BEGIN
  IF pg_catalog.to_regclass('private.r2_image_deletions') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletion_requests') IS NULL
  THEN
    RAISE EXCEPTION 'Both legacy and durable R2 deletion queues are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_legacy_transfers'
      AND column_name = 'previous_attempts'
      AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_legacy_transfers'
      AND column_name = 'previous_completed_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'private'
      AND table_name = 'r2_image_deletion_legacy_transfers'
      AND column_name = 'legacy_completed_at'
      AND data_type = 'timestamp with time zone'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS unique_index
    WHERE unique_index.indrelid = 'public.users'::regclass
      AND unique_index.indisunique
      AND unique_index.indnkeyatts = 1
      AND unique_index.indnatts = 1
      AND pg_catalog.pg_get_indexdef(unique_index.indexrelid, 1, true) = 'auth_user_id'
      AND unique_index.indpred IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'R2 transfer prerequisites or unique Auth profile mapping are not installed';
  END IF;

  PERFORM private.import_legacy_r2_image_deletions();
END;
$r2_legacy_import$;