DO $profile_policy_optimization$
DECLARE
  policy_checker_source text;
  policy_contract_definition text;
  expected_definition text;
  new_policy_checker_hash text;
  previous_policy_checker_hash constant text :=
    'be3439e4a728c5ed3567a474b22f9a363f345db90d0cba1fce9e5713c6e1f73a';
BEGIN
  SELECT routine.prosrc
  INTO policy_checker_source
  FROM pg_catalog.pg_proc AS routine
  WHERE routine.oid = 'private.assert_nexa_policy_definition_set()'::regprocedure;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The reviewed RLS policy definition checker is required';
  END IF;

  policy_checker_source := pg_catalog.replace(
    policy_checker_source,
    E'\r\n',
    E'\n'
  );

  expected_definition := $expected$  CREATE POLICY "admins can select all users"
    ON pg_temp.nexa_expected_users FOR SELECT TO authenticated
    USING ((SELECT private.is_admin()));
$expected$;

  IF pg_catalog.strpos(policy_checker_source, expected_definition) = 0 THEN
    RAISE EXCEPTION 'The expected redundant administrator select policy was not found';
  END IF;

  policy_checker_source := pg_catalog.replace(
    policy_checker_source,
    expected_definition,
    ''
  );

  expected_definition :=
    'pg_catalog.current_setting(''nexastrike.auth_profile_provisioning_uid'', true),';

  IF (
    pg_catalog.length(policy_checker_source)
    - pg_catalog.length(pg_catalog.replace(policy_checker_source, expected_definition, ''))
  ) / pg_catalog.length(expected_definition) <> 2 THEN
    RAISE EXCEPTION 'Expected two Auth provisioning current_setting policy expressions';
  END IF;

  policy_checker_source := pg_catalog.replace(
    policy_checker_source,
    expected_definition,
    '(SELECT pg_catalog.current_setting(''nexastrike.auth_profile_provisioning_uid'', true)),'
  );

  EXECUTE pg_catalog.format(
    'CREATE OR REPLACE FUNCTION private.assert_nexa_policy_definition_set() '
    || 'RETURNS void LANGUAGE plpgsql SET search_path = %L AS $body$%s$body$',
    '',
    policy_checker_source
  );

  SELECT pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.replace(routine.prosrc, E'\r\n', E'\n'),
        'UTF8'
      )
    ),
    'hex'
  )
  INTO new_policy_checker_hash
  FROM pg_catalog.pg_proc AS routine
  WHERE routine.oid = 'private.assert_nexa_policy_definition_set()'::regprocedure;

  policy_contract_definition := pg_catalog.pg_get_functiondef(
    'private.assert_nexa_profile_policy_contract()'::regprocedure
  );

  IF pg_catalog.strpos(
    policy_contract_definition,
    previous_policy_checker_hash
  ) = 0 THEN
    RAISE EXCEPTION 'The expected profile policy checker hash was not found';
  END IF;

  policy_contract_definition := pg_catalog.replace(
    policy_contract_definition,
    previous_policy_checker_hash,
    new_policy_checker_hash
  );
  EXECUTE policy_contract_definition;
END;
$profile_policy_optimization$;

DROP POLICY "admins can select all users" ON public.users;

ALTER POLICY "auth profile provisioner select"
  ON public.users
  USING (
    auth_user_id = NULLIF(
      (SELECT pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true)),
      ''
    )::uuid
  );

ALTER POLICY "auth profile provisioner insert"
  ON public.users
  WITH CHECK (
    auth_user_id = NULLIF(
      (SELECT pg_catalog.current_setting('nexastrike.auth_profile_provisioning_uid', true)),
      ''
    )::uuid
    AND role = 'user'
    AND COALESCE(banned, false) = false
    AND ban_reason IS NULL
    AND banned_at IS NULL
  );

SELECT private.assert_nexa_profile_policy_contract();
