DO $preconditions$
BEGIN
  IF pg_catalog.to_regclass('public.ticket_messages') IS NULL
    OR pg_catalog.to_regclass('private.r2_image_deletion_legacy_transfers') IS NULL
    OR pg_catalog.to_regrole('authenticated') IS NULL
    OR NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = 'public.ticket_messages'::regclass
        AND policy.polname = 'Administrators can reply as staff'
        AND policy.polcmd = 'a'
        AND policy.polpermissive
        AND policy.polroles = ARRAY[pg_catalog.to_regrole('authenticated')::oid]
    )
    OR NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_policy AS policy
      WHERE policy.polrelid = 'public.ticket_messages'::regclass
        AND policy.polname = 'Ticket participants can reply as customers'
        AND policy.polcmd = 'a'
        AND policy.polpermissive
        AND policy.polroles = ARRAY[pg_catalog.to_regrole('authenticated')::oid]
    )
  THEN
    RAISE EXCEPTION 'The reviewed ticket policies and legacy transfer table are required';
  END IF;
END;
$preconditions$;

ALTER POLICY "Ticket participants can reply as customers"
  ON public.ticket_messages
  RENAME TO "Ticket participants and administrators can reply";

ALTER POLICY "Ticket participants and administrators can reply"
  ON public.ticket_messages
  WITH CHECK (
    (
      author_id = (SELECT auth.uid())
      AND author_role = 'admin'
      AND (SELECT private.is_admin())
    )
    OR
    (
      author_id = (SELECT auth.uid())
      AND author_role = 'customer'
      AND pg_catalog.lower(author_email) = pg_catalog.lower((SELECT auth.email()))
      AND EXISTS (
        SELECT 1
        FROM public.tickets AS ticket
        WHERE ticket.id = ticket_messages.ticket_id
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
    )
  );

DROP POLICY "Administrators can reply as staff" ON public.ticket_messages;

CREATE INDEX IF NOT EXISTS r2_image_deletion_legacy_transfers_request_id_idx
  ON private.r2_image_deletion_legacy_transfers (request_id);
