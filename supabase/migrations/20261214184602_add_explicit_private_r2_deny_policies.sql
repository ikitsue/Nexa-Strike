DO $preconditions$
DECLARE
  expected_tables oid[] := ARRAY[
    'private.r2_image_deletion_legacy_transfers'::regclass::oid,
    'private.r2_image_deletion_requests'::regclass::oid,
    'private.r2_image_deletions'::regclass::oid,
    'private.r2_upload_rate_limits'::regclass::oid
  ];
  table_oid oid;
  policy_count integer;
BEGIN
  FOREACH table_oid IN ARRAY expected_tables LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS relation
      WHERE relation.oid = table_oid
        AND relation.relrowsecurity
        AND relation.relforcerowsecurity
    )
      OR pg_catalog.has_table_privilege(
        'anon', table_oid, 'SELECT,INSERT,UPDATE,DELETE'
      )
      OR pg_catalog.has_table_privilege(
        'authenticated', table_oid, 'SELECT,INSERT,UPDATE,DELETE'
      )
      OR pg_catalog.has_table_privilege(
        'service_role', table_oid, 'SELECT,INSERT,UPDATE,DELETE'
      )
    THEN
      RAISE EXCEPTION 'Private R2 tables must remain ungranted with forced RLS';
    END IF;

    SELECT pg_catalog.count(*)
    INTO policy_count
    FROM pg_catalog.pg_policy AS policy
    WHERE policy.polrelid = table_oid;

    IF policy_count = 0 THEN
      EXECUTE pg_catalog.format(
        'CREATE POLICY %I ON %s AS RESTRICTIVE FOR ALL TO PUBLIC '
        || 'USING (false) WITH CHECK (false)',
        'deny direct API access',
        table_oid::regclass
      );
    ELSIF policy_count <> 1 OR NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = table_oid
        AND policy.polname = 'deny direct API access'
        AND NOT policy.polpermissive
        AND policy.polcmd = '*'
        AND policy.polroles = ARRAY[0::oid]
        AND pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) = 'false'
        AND pg_catalog.pg_get_expr(policy.polwithcheck, policy.polrelid) = 'false'
    ) THEN
      RAISE EXCEPTION 'Unexpected policy state on private R2 table %', table_oid::regclass;
    END IF;
  END LOOP;
END;
$preconditions$;
