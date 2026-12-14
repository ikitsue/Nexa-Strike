CREATE OR REPLACE FUNCTION private.guard_profile_role_changes()
RETURNS TRIGGER
LANGUAGE PLPGSQL
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  caller_role TEXT := COALESCE(auth.jwt() ->> 'role', 'none');
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
    AND caller_role <> 'service_role'
    AND NOT (
      session_user IN ('postgres', 'supabase_admin', 'service_role')
      AND caller_role NOT IN ('anon', 'authenticated')
    )
    AND NOT private.is_admin()
  THEN
    RAISE EXCEPTION 'Only an active administrator may change profile roles'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.guard_profile_role_changes() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.guard_profile_role_changes()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS guard_profile_role_changes ON public.users;
CREATE TRIGGER guard_profile_role_changes
  BEFORE UPDATE OF role ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_profile_role_changes();;
