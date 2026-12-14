DO $preconditions$
BEGIN
  IF pg_catalog.to_regprocedure('public.request_r2_image_deletion(text)') IS NULL
    OR pg_catalog.to_regprocedure('public.claim_r2_image_deletion_requests(integer)') IS NULL
    OR pg_catalog.to_regprocedure('public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)') IS NULL
  THEN
    RAISE EXCEPTION 'The durable R2 deletion path must be installed before legacy RPCs are disabled';
  END IF;
END;
$preconditions$;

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

ALTER FUNCTION public.begin_r2_image_deletion(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.begin_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;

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

ALTER FUNCTION public.complete_r2_image_deletion(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_r2_image_deletion(text)
  FROM PUBLIC, anon, authenticated, service_role;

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

ALTER FUNCTION public.begin_r2_image_deletion(text, uuid, text, boolean)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.begin_r2_image_deletion(text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postconditions$
BEGIN
  IF pg_catalog.has_function_privilege(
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
    RAISE EXCEPTION 'Legacy R2 deletion RPCs must remain inaccessible to client and worker roles'
      USING ERRCODE = '55000';
  END IF;
END;
$postconditions$;