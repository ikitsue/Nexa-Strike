-- Test-only placeholders for missing prerequisites in the historical migration chain.
-- Never apply this fixture to a hosted or shared database.
DO $bootstrap$
BEGIN
  IF pg_catalog.to_regprocedure('public.handle_new_user()') IS NULL THEN
    EXECUTE $create_function$
      CREATE FUNCTION public.handle_new_user()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $stub$
      BEGIN
        RAISE EXCEPTION 'test-only legacy provisioner stub must not run';
      END;
      $stub$
    $create_function$;
  END IF;

  IF pg_catalog.to_regprocedure('public.rls_auto_enable()') IS NULL THEN
    EXECUTE $create_function$
      CREATE FUNCTION public.rls_auto_enable()
      RETURNS void
      LANGUAGE plpgsql
      AS $stub$
      BEGIN
        RETURN;
      END;
      $stub$
    $create_function$;
  END IF;
END;
$bootstrap$;
