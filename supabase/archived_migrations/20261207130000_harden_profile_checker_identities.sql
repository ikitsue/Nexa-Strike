DO $profile_checker_identities$
DECLARE
  provisioner_role oid;
  internal_checker record;
  external_checker record;
  handler record;
  internal_body text;
  external_body text;
  internal_final_body text;
  external_final_body text;
  owner_predicate text;
  external_insertion_anchor text;
  external_insertion_replacement text;
  profile_checker_declaration text :=
    E'      policy_contract record;\r\n      profile_function_contract record;';
  external_checker_addition text := $external_checker_addition$
      SELECT
        contract.proowner,
        contract.prosrc,
        contract.prosecdef,
        contract.proconfig,
        contract.provolatile,
        contract.prorettype,
        contract.pronargs,
        contract.proretset,
        contract.proisstrict,
        contract.proleakproof,
        contract.proparallel,
        contract.prokind,
        contract.procost,
        contract.prorows,
        contract.provariadic,
        contract.prosupport,
        contract.proargdefaults,
        contract.proargmodes,
        contract.proallargtypes,
        contract.proargnames,
        contract.proacl,
        language.lanname
      INTO profile_function_contract
      FROM pg_catalog.pg_proc AS contract
      JOIN pg_catalog.pg_language AS language
        ON language.oid = contract.prolang
      WHERE contract.oid = 'private.assert_nexa_profile_function_contract()'::regprocedure;

      IF NOT FOUND
        OR pg_catalog.pg_get_userbyid(profile_function_contract.proowner) <> 'postgres'
        OR pg_catalog.encode(
          pg_catalog.sha256(
            pg_catalog.convert_to(profile_function_contract.prosrc, 'UTF8')
          ),
          'hex'
        ) <> '7464490b6c81bd1288e20a8bc406365a91dd5c07970707747e9ef6a08eccaee1'
        OR profile_function_contract.prosecdef
        OR profile_function_contract.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
        OR profile_function_contract.provolatile <> 'v'
        OR profile_function_contract.prorettype <> 'void'::regtype
        OR profile_function_contract.pronargs <> 0
        OR profile_function_contract.proretset
        OR profile_function_contract.proisstrict
        OR profile_function_contract.proleakproof
        OR profile_function_contract.proparallel <> 'u'
        OR profile_function_contract.prokind <> 'f'
        OR profile_function_contract.procost <> 100
        OR profile_function_contract.prorows <> 0
        OR profile_function_contract.provariadic <> 0::oid
        OR profile_function_contract.prosupport::oid <> 0::oid
        OR profile_function_contract.proargdefaults IS NOT NULL
        OR profile_function_contract.proargmodes IS NOT NULL
        OR profile_function_contract.proallargtypes IS NOT NULL
        OR profile_function_contract.proargnames IS NOT NULL
        OR profile_function_contract.lanname <> 'plpgsql'
        OR EXISTS (
          SELECT 1
          FROM pg_catalog.aclexplode(
            COALESCE(
              profile_function_contract.proacl,
              pg_catalog.acldefault('f', profile_function_contract.proowner)
            )
          ) AS privilege
          WHERE privilege.grantee <> profile_function_contract.proowner
        )
        OR pg_catalog.has_function_privilege(
          'anon', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'authenticated', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
        )
        OR pg_catalog.has_function_privilege(
          'service_role', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
        )
      THEN
        RAISE EXCEPTION 'Profile function checker body, properties, or ACL has drifted'
          USING ERRCODE = '55000';
      END IF;
$external_checker_addition$;
BEGIN
  SELECT role.oid
  INTO provisioner_role
  FROM pg_catalog.pg_roles AS role
  WHERE role.rolname = 'nexa_strike_profile_provisioner';

  IF provisioner_role IS NULL
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles AS role
      WHERE role.oid = provisioner_role
        AND (
          role.rolsuper OR role.rolcreatedb OR role.rolcreaterole
          OR role.rolinherit OR role.rolcanlogin OR role.rolreplication
          OR role.rolbypassrls
        )
    )
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_auth_members AS membership
      WHERE membership.roleid = provisioner_role
        OR membership.member = provisioner_role
    )
  THEN
    RAISE EXCEPTION 'The dedicated Auth provisioner role is missing or not isolated'
      USING ERRCODE = '55000';
  END IF;

  SELECT
    function_info.proowner,
    function_info.prosecdef,
    function_info.proconfig,
    function_info.provolatile,
    function_info.prorettype,
    function_info.pronargs,
    language.lanname
  INTO handler
  FROM pg_catalog.pg_proc AS function_info
  JOIN pg_catalog.pg_language AS language
    ON language.oid = function_info.prolang
  WHERE function_info.oid = 'private.handle_new_user()'::regprocedure;

  IF NOT FOUND
    OR handler.proowner <> provisioner_role
    OR NOT handler.prosecdef
    OR handler.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR handler.provolatile <> 'v'
    OR handler.prorettype <> 'trigger'::regtype
    OR handler.pronargs <> 0
    OR handler.lanname <> 'plpgsql'
  THEN
    RAISE EXCEPTION 'The Auth handler must already have the reviewed owner and execution properties'
      USING ERRCODE = '55000';
  END IF;

  SELECT
    function_info.proowner,
    function_info.prosrc,
    function_info.prosecdef,
    function_info.proconfig,
    function_info.provolatile,
    function_info.prorettype,
    function_info.pronargs,
    function_info.proretset,
    function_info.proisstrict,
    function_info.proleakproof,
    function_info.proparallel,
    function_info.prokind,
    function_info.procost,
    function_info.prorows,
    function_info.provariadic,
    function_info.prosupport,
    function_info.proargdefaults,
    function_info.proargmodes,
    function_info.proallargtypes,
    function_info.proargnames,
    function_info.proacl,
    language.lanname
  INTO internal_checker
  FROM pg_catalog.pg_proc AS function_info
  JOIN pg_catalog.pg_language AS language
    ON language.oid = function_info.prolang
  WHERE function_info.oid =
    'private.assert_nexa_profile_function_contract()'::regprocedure;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The internal profile checker is missing'
      USING ERRCODE = '55000';
  END IF;

  SELECT
    function_info.proowner,
    function_info.prosrc,
    function_info.prosecdef,
    function_info.proconfig,
    function_info.provolatile,
    function_info.prorettype,
    function_info.pronargs,
    function_info.proretset,
    function_info.proisstrict,
    function_info.proleakproof,
    function_info.proparallel,
    function_info.prokind,
    function_info.procost,
    function_info.prorows,
    function_info.provariadic,
    function_info.prosupport,
    function_info.proargdefaults,
    function_info.proargmodes,
    function_info.proallargtypes,
    function_info.proargnames,
    function_info.proacl,
    language.lanname
  INTO external_checker
  FROM pg_catalog.pg_proc AS function_info
  JOIN pg_catalog.pg_language AS language
    ON language.oid = function_info.prolang
  WHERE function_info.oid =
    'private.assert_nexa_profile_policy_contract()'::regprocedure;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The external profile checker is missing'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.pg_get_userbyid(internal_checker.proowner) <> 'postgres'
    OR internal_checker.prosecdef
    OR internal_checker.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR internal_checker.provolatile <> 'v'
    OR internal_checker.prorettype <> 'void'::regtype
    OR internal_checker.pronargs <> 0
    OR internal_checker.proretset
    OR internal_checker.proisstrict
    OR internal_checker.proleakproof
    OR internal_checker.proparallel <> 'u'
    OR internal_checker.prokind <> 'f'
    OR internal_checker.procost <> 100
    OR internal_checker.prorows <> 0
    OR internal_checker.provariadic <> 0::oid
    OR internal_checker.prosupport::oid <> 0::oid
    OR internal_checker.proargdefaults IS NOT NULL
    OR internal_checker.proargmodes IS NOT NULL
    OR internal_checker.proallargtypes IS NOT NULL
    OR internal_checker.proargnames IS NOT NULL
    OR internal_checker.lanname <> 'plpgsql'
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          internal_checker.proacl,
          pg_catalog.acldefault('f', internal_checker.proowner)
        )
      ) AS privilege
      WHERE privilege.grantee <> internal_checker.proowner
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
  THEN
    RAISE EXCEPTION 'The internal profile checker execution contract or ACL has drifted'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.pg_get_userbyid(external_checker.proowner) <> 'postgres'
    OR external_checker.prosecdef
    OR external_checker.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR external_checker.provolatile <> 'v'
    OR external_checker.prorettype <> 'void'::regtype
    OR external_checker.pronargs <> 0
    OR external_checker.proretset
    OR external_checker.proisstrict
    OR external_checker.proleakproof
    OR external_checker.proparallel <> 'u'
    OR external_checker.prokind <> 'f'
    OR external_checker.procost <> 100
    OR external_checker.prorows <> 0
    OR external_checker.provariadic <> 0::oid
    OR external_checker.prosupport::oid <> 0::oid
    OR external_checker.proargdefaults IS NOT NULL
    OR external_checker.proargmodes IS NOT NULL
    OR external_checker.proallargtypes IS NOT NULL
    OR external_checker.proargnames IS NOT NULL
    OR external_checker.lanname <> 'plpgsql'
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          external_checker.proacl,
          pg_catalog.acldefault('f', external_checker.proowner)
        )
      ) AS privilege
      WHERE privilege.grantee <> external_checker.proowner
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
  THEN
    RAISE EXCEPTION 'The external profile checker execution contract or ACL has drifted'
      USING ERRCODE = '55000';
  END IF;

  internal_body := internal_checker.prosrc;
  external_body := external_checker.prosrc;
  owner_predicate :=
    'pg_catalog.pg_get_userbyid(auth_handler.proowner)'
    || CASE
      WHEN pg_catalog.strpos(internal_body, E'\r\n') > 0
        THEN E'\r\n'
      ELSE E'\n'
    END
    || '          NOT IN (''postgres'', ''nexa_strike_profile_provisioner'')';

  IF pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(internal_body, 'UTF8')),
       'hex'
     ) = '3647c9c318cf0af53eb123dee239da587ceceacaa72b1a404b6066510aee8a79'
    AND pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(external_body, 'UTF8')),
      'hex'
    ) = 'a16de435f7f9b5a742bca07f1c8cdfcb41622e5dbea3203275aa1246b8ec0a19'
  THEN
    internal_final_body := pg_catalog.replace(
      internal_body,
      owner_predicate,
      'auth_handler.proowner <> provisioner_role'
    );
    IF pg_catalog.length(internal_body)
        - pg_catalog.length(pg_catalog.replace(internal_body, owner_predicate, ''))
        <> pg_catalog.length(owner_predicate)
    THEN
      RAISE EXCEPTION 'The historical internal checker owner predicate is not exact'
        USING ERRCODE = '55000';
    END IF;

    external_checker_addition := pg_catalog.replace(
      pg_catalog.replace(external_checker_addition, E'\r\n', E'\n'),
      E'\n',
      E'\r\n'
    );
    IF pg_catalog.left(external_checker_addition, 2) IS DISTINCT FROM E'\r\n'
      OR pg_catalog.right(external_checker_addition, 2) IS DISTINCT FROM E'\r\n'
    THEN
      RAISE EXCEPTION 'The strict external checker fragment has unexpected boundaries'
        USING ERRCODE = '55000';
    END IF;
    external_checker_addition := pg_catalog.substr(
      external_checker_addition,
      3,
      pg_catalog.length(external_checker_addition) - 4
    );

    external_insertion_anchor :=
      E'      END IF;\r\n\r\n      PERFORM private.assert_nexa_policy_definition_set();';
    external_insertion_replacement :=
      E'      END IF;\r\n\r\n'
      || external_checker_addition
      || E'\r\n      PERFORM private.assert_nexa_policy_definition_set();';

    external_final_body := pg_catalog.replace(
      external_body,
      E'      policy_contract record;\r\n      has_partitioned_root boolean;',
      profile_checker_declaration || E'\r\n      has_partitioned_root boolean;'
    );
    external_final_body := pg_catalog.replace(
      external_final_body,
      external_insertion_anchor,
      external_insertion_replacement
    );

    IF pg_catalog.length(external_body)
        - pg_catalog.length(pg_catalog.replace(
          external_body,
          E'      policy_contract record;\r\n      has_partitioned_root boolean;',
          ''
        )) <> pg_catalog.length(
          E'      policy_contract record;\r\n      has_partitioned_root boolean;'
        )
      OR pg_catalog.length(external_body)
        - pg_catalog.length(pg_catalog.replace(
          external_body,
          external_insertion_anchor,
          ''
        )) <> pg_catalog.length(
          external_insertion_anchor
        )
    THEN
      RAISE EXCEPTION 'The historical external checker insertion points are not exact'
        USING ERRCODE = '55000';
    END IF;

    IF pg_catalog.length(external_final_body)
        - pg_catalog.length(pg_catalog.replace(
          external_final_body,
          'profile_function_contract record;',
          ''
        )) <> pg_catalog.length('profile_function_contract record;')
      OR pg_catalog.length(external_final_body)
        - pg_catalog.length(pg_catalog.replace(
          external_final_body,
          E'      WHERE contract.oid = ''private.assert_nexa_profile_function_contract()''::regprocedure;',
          ''
        )) <> pg_catalog.length(
          E'      WHERE contract.oid = ''private.assert_nexa_profile_function_contract()''::regprocedure;'
        )
    THEN
      RAISE EXCEPTION 'The strict external checker identity control is not unique'
        USING ERRCODE = '55000';
    END IF;

    IF pg_catalog.encode(
         pg_catalog.sha256(pg_catalog.convert_to(internal_final_body, 'UTF8')),
         'hex'
       ) <> '7464490b6c81bd1288e20a8bc406365a91dd5c07970707747e9ef6a08eccaee1'
      OR pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(external_final_body, 'UTF8')),
        'hex'
      ) <> 'f086b0b27a26d7147912a305341647dd3e7ec71a445cfe3b476a491ddd42809a'
    THEN
      RAISE EXCEPTION 'Generated checker bodies do not match both strict candidate hashes'
        USING ERRCODE = '55000';
    END IF;
  ELSIF pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(internal_body, 'UTF8')),
          'hex'
        ) = '7464490b6c81bd1288e20a8bc406365a91dd5c07970707747e9ef6a08eccaee1'
    AND pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(external_body, 'UTF8')),
      'hex'
    ) = 'f086b0b27a26d7147912a305341647dd3e7ec71a445cfe3b476a491ddd42809a'
  THEN
    internal_final_body := internal_body;
    external_final_body := external_body;
  ELSE
    RAISE EXCEPTION 'Mixed or unknown profile checker identities are not accepted'
      USING ERRCODE = '55000';
  END IF;

  PERFORM private.assert_nexa_profile_function_contract();
  PERFORM private.assert_nexa_profile_policy_contract();

  IF pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(internal_body, 'UTF8')),
       'hex'
     ) = '3647c9c318cf0af53eb123dee239da587ceceacaa72b1a404b6066510aee8a79'
  THEN
    EXECUTE pg_catalog.format(
      'CREATE OR REPLACE FUNCTION private.assert_nexa_profile_function_contract() RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '''' AS %L',
      internal_final_body
    );

    EXECUTE pg_catalog.format(
      'CREATE OR REPLACE FUNCTION private.assert_nexa_profile_policy_contract() RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '''' AS %L',
      external_final_body
    );
  END IF;

  SELECT
    function_info.proowner,
    function_info.prosrc,
    function_info.prosecdef,
    function_info.proconfig,
    function_info.provolatile,
    function_info.prorettype,
    function_info.pronargs,
    function_info.proretset,
    function_info.proisstrict,
    function_info.proleakproof,
    function_info.proparallel,
    function_info.prokind,
    function_info.procost,
    function_info.prorows,
    function_info.provariadic,
    function_info.prosupport,
    function_info.proargdefaults,
    function_info.proargmodes,
    function_info.proallargtypes,
    function_info.proargnames,
    function_info.proacl,
    language.lanname
  INTO internal_checker
  FROM pg_catalog.pg_proc AS function_info
  JOIN pg_catalog.pg_language AS language
    ON language.oid = function_info.prolang
  WHERE function_info.oid =
    'private.assert_nexa_profile_function_contract()'::regprocedure;

  SELECT
    function_info.proowner,
    function_info.prosrc,
    function_info.prosecdef,
    function_info.proconfig,
    function_info.provolatile,
    function_info.prorettype,
    function_info.pronargs,
    function_info.proretset,
    function_info.proisstrict,
    function_info.proleakproof,
    function_info.proparallel,
    function_info.prokind,
    function_info.procost,
    function_info.prorows,
    function_info.provariadic,
    function_info.prosupport,
    function_info.proargdefaults,
    function_info.proargmodes,
    function_info.proallargtypes,
    function_info.proargnames,
    function_info.proacl,
    language.lanname
  INTO external_checker
  FROM pg_catalog.pg_proc AS function_info
  JOIN pg_catalog.pg_language AS language
    ON language.oid = function_info.prolang
  WHERE function_info.oid =
    'private.assert_nexa_profile_policy_contract()'::regprocedure;

  IF pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(internal_checker.prosrc, 'UTF8')),
       'hex'
     ) <> '7464490b6c81bd1288e20a8bc406365a91dd5c07970707747e9ef6a08eccaee1'
    OR pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(external_checker.prosrc, 'UTF8')),
      'hex'
    ) <> 'f086b0b27a26d7147912a305341647dd3e7ec71a445cfe3b476a491ddd42809a'
    OR pg_catalog.pg_get_userbyid(internal_checker.proowner) <> 'postgres'
    OR pg_catalog.pg_get_userbyid(external_checker.proowner) <> 'postgres'
    OR internal_checker.prosecdef
    OR external_checker.prosecdef
    OR internal_checker.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR external_checker.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
    OR internal_checker.provolatile <> 'v'
    OR external_checker.provolatile <> 'v'
    OR internal_checker.prorettype <> 'void'::regtype
    OR external_checker.prorettype <> 'void'::regtype
    OR internal_checker.pronargs <> 0
    OR external_checker.pronargs <> 0
    OR internal_checker.proretset
    OR external_checker.proretset
    OR internal_checker.proisstrict
    OR external_checker.proisstrict
    OR internal_checker.proleakproof
    OR external_checker.proleakproof
    OR internal_checker.proparallel <> 'u'
    OR external_checker.proparallel <> 'u'
    OR internal_checker.prokind <> 'f'
    OR external_checker.prokind <> 'f'
    OR internal_checker.procost <> 100
    OR external_checker.procost <> 100
    OR internal_checker.prorows <> 0
    OR external_checker.prorows <> 0
    OR internal_checker.provariadic <> 0::oid
    OR external_checker.provariadic <> 0::oid
    OR internal_checker.prosupport::oid <> 0::oid
    OR external_checker.prosupport::oid <> 0::oid
    OR internal_checker.proargdefaults IS NOT NULL
    OR external_checker.proargdefaults IS NOT NULL
    OR internal_checker.proargmodes IS NOT NULL
    OR external_checker.proargmodes IS NOT NULL
    OR internal_checker.proallargtypes IS NOT NULL
    OR external_checker.proallargtypes IS NOT NULL
    OR internal_checker.proargnames IS NOT NULL
    OR external_checker.proargnames IS NOT NULL
    OR internal_checker.lanname <> 'plpgsql'
    OR external_checker.lanname <> 'plpgsql'
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          internal_checker.proacl,
          pg_catalog.acldefault('f', internal_checker.proowner)
        )
      ) AS privilege
      WHERE privilege.grantee <> internal_checker.proowner
    )
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(
          external_checker.proacl,
          pg_catalog.acldefault('f', external_checker.proowner)
        )
      ) AS privilege
      WHERE privilege.grantee <> external_checker.proowner
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'private.assert_nexa_profile_function_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'anon', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'authenticated', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
    OR pg_catalog.has_function_privilege(
      'service_role', 'private.assert_nexa_profile_policy_contract()', 'EXECUTE'
    )
  THEN
    RAISE EXCEPTION 'Strict profile checker postconditions or ACLs have drifted'
      USING ERRCODE = '55000';
  END IF;

  PERFORM private.assert_nexa_profile_function_contract();
  PERFORM private.assert_nexa_profile_policy_contract();
END;
$profile_checker_identities$;
