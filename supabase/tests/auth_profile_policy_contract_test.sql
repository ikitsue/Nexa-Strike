BEGIN;
SELECT plan(9);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS relation
    WHERE relation.relnamespace = 'public'::regnamespace
      AND relation.relname = ANY(
        ARRAY['users', 'maps', 'utility_points', 'suggestions', 'clips', 'comments']
      )
      AND relation.relkind IN ('r', 'p')
      AND (NOT relation.relrowsecurity OR NOT relation.relforcerowsecurity)
  ),
  'all profile and content tables keep enabled and forced RLS'
);

SELECT lives_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  'the deployed profile and admin policy set matches the reviewed contract'
);

CREATE TABLE public.comments_contract_descendant_test ()
  INHERITS (public.comments);
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a relation inheriting from a protected table is rejected'
);
DROP TABLE public.comments_contract_descendant_test;

ALTER TABLE public.comments RENAME TO comments_contract_original;
CREATE TABLE public.comments (id integer)
  PARTITION BY RANGE (id);
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a partitioned protected root is rejected'
);
DROP TABLE public.comments;
ALTER TABLE public.comments_contract_original RENAME TO comments;

DROP POLICY "users can select own row" ON public.users;
CREATE POLICY "users can select own row"
  ON public.users AS RESTRICTIVE FOR UPDATE TO anon
  USING (true)
  WITH CHECK (true);
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a same-named policy with divergent command, role, expressions, and permissive mode blocks validation'
);
DROP POLICY "users can select own row" ON public.users;
CREATE POLICY "users can select own row"
  ON public.users FOR SELECT TO authenticated
  USING (id = (SELECT private.current_profile_id()) OR (SELECT private.is_admin()));

DROP POLICY "users can select own row" ON public.users;
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'a missing own-row and administrator policy blocks validation'
);
CREATE POLICY "users can select own row"
  ON public.users FOR SELECT TO authenticated
  USING (id = (SELECT private.current_profile_id()) OR (SELECT private.is_admin()));

CREATE POLICY "unexpected_policy_contract_test"
  ON public.comments FOR SELECT TO authenticated
  USING (true);
SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'an additional unreviewed policy blocks validation'
);
DROP POLICY "unexpected_policy_contract_test" ON public.comments;

SELECT lives_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  'restoring the reviewed policy set restores validation'
);

CREATE OR REPLACE FUNCTION private.assert_nexa_profile_function_contract()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $altered_function_checker$
BEGIN
  RETURN;
END;
$altered_function_checker$;

SELECT throws_ok(
  'SELECT private.assert_nexa_profile_policy_contract()',
  '55000',
  NULL,
  'the external checker rejects drift in the internal checker identity'
);

SELECT * FROM finish();
ROLLBACK;
