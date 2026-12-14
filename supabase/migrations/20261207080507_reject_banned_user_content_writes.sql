CREATE OR REPLACE FUNCTION private.reject_banned_user_content_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  profile_id integer;
  profile_is_banned boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    IF current_user IN ('postgres', 'supabase_admin') THEN
      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;
      RETURN NEW;
    END IF;

    IF current_user = 'service_role'
      AND TG_OP = 'UPDATE'
      AND TG_TABLE_NAME = 'clips'
      AND (to_jsonb(NEW) - 'file_path') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'file_path')
      AND (to_jsonb(NEW) -> 'file_path') IS DISTINCT FROM (to_jsonb(OLD) -> 'file_path')
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'A verified user identity is required for content mutations'
      USING ERRCODE = '42501';
  END IF;

  profile_id := private.current_profile_id();
  IF profile_id IS NULL THEN
    RAISE EXCEPTION 'A permitted linked profile is required for content mutations'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(user_profile.banned, true)
  INTO profile_is_banned
  FROM public.users AS user_profile
  WHERE user_profile.id = profile_id;

  IF NOT FOUND OR profile_is_banned THEN
    RAISE EXCEPTION 'A permitted linked profile is required for content mutations'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.reject_banned_user_content_writes() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.reject_banned_user_content_writes()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER reject_banned_user_content_writes
BEFORE INSERT OR UPDATE OR DELETE ON public.suggestions
FOR EACH ROW
EXECUTE FUNCTION private.reject_banned_user_content_writes();

CREATE TRIGGER reject_banned_user_content_writes
BEFORE INSERT OR UPDATE OR DELETE ON public.clips
FOR EACH ROW
EXECUTE FUNCTION private.reject_banned_user_content_writes();

CREATE TRIGGER reject_banned_user_content_writes
BEFORE INSERT OR UPDATE OR DELETE ON public.comments
FOR EACH ROW
EXECUTE FUNCTION private.reject_banned_user_content_writes();