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
  EXECUTE FUNCTION private.guard_profile_role_changes();

CREATE OR REPLACE FUNCTION public.create_ticket_rate_limited(
  ticket_owner_id UUID,
  ticket_reporter_name VARCHAR,
  ticket_title VARCHAR,
  ticket_message TEXT,
  ticket_category TEXT,
  ticket_priority TEXT
)
RETURNS UUID
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  profile_email TEXT;
  profile_is_banned BOOLEAN;
  recent_count BIGINT;
  daily_count BIGINT;
  ticket_id UUID;
BEGIN
  IF ticket_owner_id IS NULL THEN
    RAISE EXCEPTION 'A verified Auth user is required to create a ticket'
      USING ERRCODE = '42501';
  END IF;

  IF ticket_category IS NULL
    OR ticket_category NOT IN ('bug', 'feature', 'account', 'other', 'ban_appeal')
    OR ticket_priority IS NULL
    OR ticket_priority NOT IN ('normal', 'high', 'urgent')
  THEN
    RAISE EXCEPTION 'Unsupported ticket category or priority'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    user_profile.email,
    COALESCE(user_profile.banned, true)
  INTO profile_email, profile_is_banned
  FROM public.users AS user_profile
  JOIN auth.users AS auth_user
    ON auth_user.id = user_profile.auth_user_id
  WHERE user_profile.auth_user_id = ticket_owner_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A valid linked profile is required to create a ticket'
      USING ERRCODE = '42501';
  END IF;

  IF (profile_is_banned AND ticket_category <> 'ban_appeal')
    OR (NOT profile_is_banned AND ticket_category = 'ban_appeal')
  THEN
    RAISE EXCEPTION 'Ticket category is not permitted for this account'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user:' || ticket_owner_id::TEXT, 0)
  );

  SELECT count(*)
  INTO recent_count
  FROM public.tickets
  WHERE owner_id = ticket_owner_id
    AND created_at >= pg_catalog.now() - INTERVAL '15 minutes';

  SELECT count(*)
  INTO daily_count
  FROM public.tickets
  WHERE owner_id = ticket_owner_id
    AND created_at >= pg_catalog.now() - INTERVAL '1 day';

  IF recent_count >= 5 OR daily_count >= 20 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.tickets (
    owner_id,
    reporter_name,
    reporter_email,
    title,
    message,
    category,
    priority
  )
  VALUES (
    ticket_owner_id,
    ticket_reporter_name,
    profile_email,
    ticket_title,
    ticket_message,
    ticket_category,
    ticket_priority
  )
  RETURNING id INTO ticket_id;

  RETURN ticket_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_ticket_rate_limited(
  UUID, VARCHAR, VARCHAR, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_ticket_rate_limited(
  UUID, VARCHAR, VARCHAR, TEXT, TEXT, TEXT
) TO service_role;

DROP POLICY "Ticket participants can reply as customers"
  ON public.ticket_messages;

CREATE POLICY "Ticket participants can reply as customers"
  ON public.ticket_messages
  FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = (SELECT auth.uid())
    AND author_role = 'customer'
    AND lower(author_email) = lower((SELECT auth.email()))
    AND EXISTS (
      SELECT 1
      FROM public.tickets AS ticket
      WHERE ticket.id = ticket_id
        AND private.can_view_ticket(ticket.owner_id, ticket.reporter_email)
        AND NOT (SELECT private.is_admin())
        AND EXISTS (
          SELECT 1
          FROM public.users AS owner_profile
          WHERE owner_profile.id = (SELECT private.current_profile_id())
            AND (
              owner_profile.banned IS FALSE
              OR ticket.category = 'ban_appeal'
            )
        )
    )
  );