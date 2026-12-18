BEGIN;
SELECT plan(23);
\ir fixtures/jwt_claim_compatibility.sql

INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
VALUES
  (
    '71111111-1111-4111-8111-111111111111',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-normal@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_normal"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '72222222-2222-4222-8222-222222222222',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-banned@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_banned"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '73333333-3333-4333-8333-333333333333',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-no-profile@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_no_profile"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '74444444-4444-4444-8444-444444444444',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-rate-window@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_rate_window"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '75555555-5555-4555-8555-555555555555',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-rate-daily@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_rate_daily"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '76666666-6666-4666-8666-666666666666',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-null-ban@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_null_ban"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  );

UPDATE public.users
SET banned = true,
    ban_reason = 'test',
    banned_at = pg_catalog.now()
WHERE auth_user_id = '72222222-2222-4222-8222-222222222222';

UPDATE public.users
SET banned = NULL
WHERE auth_user_id = '76666666-6666-4666-8666-666666666666';

DELETE FROM public.users
WHERE auth_user_id = '73333333-3333-4333-8333-333333333333';

INSERT INTO public.tickets (
  owner_id,
  reporter_email,
  title,
  message,
  category,
  priority
)
VALUES (
  '72222222-2222-4222-8222-222222222222',
  'ticket-banned@example.invalid',
  'Existing ordinary ticket',
  'Created as a policy fixture',
  'bug',
  'normal'
);

INSERT INTO public.tickets (
  owner_id,
  reporter_email,
  title,
  message,
  category,
  priority
)
VALUES (
  '76666666-6666-4666-8666-666666666666',
  'ticket-null-ban@example.invalid',
  'NULL-banned ordinary ticket',
  'Created as a policy fixture',
  'bug',
  'normal'
);

INSERT INTO public.tickets (
  owner_id,
  reporter_email,
  title,
  message,
  category,
  priority,
  created_at
)
SELECT
  '75555555-5555-4555-8555-555555555555',
  'ticket-rate-daily@example.invalid',
  'Daily rate fixture ' || attempt,
  'Created as a rate-limit fixture',
  'bug',
  'normal',
  pg_catalog.now() - INTERVAL '1 hour'
FROM pg_catalog.generate_series(1, 20) AS rate_attempt(attempt);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT lives_ok(
  $$SELECT public.create_ticket_rate_limited(
    '71111111-1111-4111-8111-111111111111',
    'Normal user',
    'Normal support ticket',
    'A routine support request',
    'bug',
    'normal'
  )$$,
  'a non-banned user can create an ordinary ticket through the RPC'
);
SELECT is(
  (SELECT owner_id FROM public.tickets WHERE title = 'Normal support ticket'),
  '71111111-1111-4111-8111-111111111111'::uuid,
  'the server RPC stores the owner identity supplied after Auth verification'
);
SELECT is(
  (SELECT reporter_email::text FROM public.tickets WHERE title = 'Normal support ticket'),
  'ticket-normal@example.invalid'::text,
  'the RPC derives the reporter email from the linked profile'
);
SELECT ok(
  pg_catalog.to_regprocedure(
    'public.create_ticket_rate_limited(uuid, character varying, character varying, character varying, text, text, text)'
  ) IS NULL,
  'the legacy seven-argument ticket RPC has been removed'
);
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    '71111111-1111-4111-8111-111111111111',
    'Normal user',
    'Forged ban appeal',
    'This user is not banned',
    'ban_appeal',
    'normal'
  )$$,
  '42501',
  NULL,
  'a non-banned user cannot falsify the ban appeal category'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.tickets', 'INSERT'),
  'authenticated users cannot bypass the RPC with direct ticket inserts'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"71111111-1111-4111-8111-111111111111","role":"authenticated"}';
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    '72222222-2222-4222-8222-222222222222',
    'Normal user',
    'Forged owner RPC call',
    'A direct authenticated call cannot attach another account',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'authenticated users cannot directly call the service-only RPC'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT lives_ok(
  $$SELECT public.create_ticket_rate_limited(
    '72222222-2222-4222-8222-222222222222',
    'Banned user',
    'Ban appeal ticket',
    'I am contesting my ban',
    'ban_appeal',
    'normal'
  )$$,
  'a banned user can create a ban appeal ticket'
);
SELECT is(
  (SELECT owner_id FROM public.tickets WHERE title = 'Ban appeal ticket'),
  '72222222-2222-4222-8222-222222222222'::uuid,
  'the banned appeal remains linked to the authenticated owner'
);
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    '72222222-2222-4222-8222-222222222222',
    'Banned user',
    'Ordinary ticket',
    'This is not a ban appeal',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'a banned user cannot create an ordinary ticket'
);
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    '76666666-6666-4666-8666-666666666666',
    'NULL-banned user',
    'NULL-banned ordinary ticket attempt',
    'An unresolved ban state is treated as banned',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'a profile with a NULL ban state cannot create an ordinary ticket'
);
SELECT lives_ok(
  $$SELECT public.create_ticket_rate_limited(
    '76666666-6666-4666-8666-666666666666',
    'NULL-banned user',
    'NULL-banned ban appeal',
    'An unresolved ban state may still submit an appeal',
    'ban_appeal',
    'normal'
  )$$,
  'a profile with a NULL ban state can create a ban appeal'
);
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"72222222-2222-4222-8222-222222222222","role":"authenticated","email":"ticket-banned@example.invalid"}';
SELECT lives_ok(
  $$
    INSERT INTO public.ticket_messages (
      ticket_id, author_id, author_email, author_role, message
    )
    SELECT
      ticket.id, auth.uid(), auth.email(), 'customer', 'Appeal follow-up'
    FROM public.tickets AS ticket
    WHERE ticket.title = 'Ban appeal ticket'
  $$,
  'a banned user can reply to a ban appeal ticket'
);
SELECT throws_ok(
  $$
    INSERT INTO public.ticket_messages (
      ticket_id, author_id, author_email, author_role, message
    )
    SELECT
      ticket.id, auth.uid(), auth.email(), 'customer', 'Ordinary follow-up'
    FROM public.tickets AS ticket
    WHERE ticket.title = 'Existing ordinary ticket'
  $$,
  '42501',
  NULL,
  'a banned user cannot reply to an ordinary ticket'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"76666666-6666-4666-8666-666666666666","role":"authenticated","email":"ticket-null-ban@example.invalid"}';
SELECT throws_ok(
  $$
    INSERT INTO public.ticket_messages (
      ticket_id, author_id, author_email, author_role, message
    )
    SELECT
      ticket.id, auth.uid(), auth.email(), 'customer', 'Ordinary follow-up'
    FROM public.tickets AS ticket
    WHERE ticket.title = 'NULL-banned ordinary ticket'
  $$,
  '42501',
  NULL,
  'a profile with a NULL ban state cannot reply to an ordinary ticket'
);
SELECT lives_ok(
  $$
    INSERT INTO public.ticket_messages (
      ticket_id, author_id, author_email, author_role, message
    )
    SELECT
      ticket.id, auth.uid(), auth.email(), 'customer', 'Appeal follow-up'
    FROM public.tickets AS ticket
    WHERE ticket.title = 'NULL-banned ban appeal'
  $$,
  'a profile with a NULL ban state can reply to a ban appeal'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"71111111-1111-4111-8111-111111111111","role":"authenticated","email":"ticket-normal@example.invalid"}';
SELECT lives_ok(
  $$
    INSERT INTO public.ticket_messages (
      ticket_id, author_id, author_email, author_role, message
    )
    SELECT
      ticket.id, auth.uid(), auth.email(), 'customer', 'Customer follow-up'
    FROM public.tickets AS ticket
    WHERE ticket.title = 'Normal support ticket'
  $$,
  'a non-banned user can still reply to an ordinary ticket'
);

RESET ROLE;
SET LOCAL ROLE anon;
SET LOCAL request.jwt.claims = '{"role":"anon"}';
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    NULL,
    'Anonymous',
    'Anonymous ticket',
    'No account identity is available',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'anon cannot execute the ticket RPC or attach a user identity'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    NULL,
    'Service role',
    'Direct service ticket',
    'No end-user identity is available',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'the RPC refuses a service-role call without a linked Auth profile'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT throws_ok(
  $$SELECT public.create_ticket_rate_limited(
    '73333333-3333-4333-8333-333333333333',
    'No profile',
    'Missing profile ticket',
    'No valid linked profile exists',
    'bug',
    'normal'
  )$$,
  '42501',
  NULL,
  'an Auth user without a valid profile cannot create a ticket'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT lives_ok(
  $$
    DO $block$
    DECLARE
      attempt INTEGER;
    BEGIN
      FOR attempt IN 1..5 LOOP
        PERFORM public.create_ticket_rate_limited(
          '74444444-4444-4444-8444-444444444444',
          'Rate user',
          'Rate window ticket ' || attempt,
          'Rate limit fixture',
          'bug',
          'normal'
        );
      END LOOP;
    END;
    $block$;
  $$,
  'five submissions remain allowed within the existing rate window'
);
SELECT is(
  public.create_ticket_rate_limited(
    '74444444-4444-4444-8444-444444444444',
    'Rate user',
    'Sixth rate window ticket',
    'Rate limit fixture',
    'bug',
    'normal'
  ),
  NULL::uuid,
  'the sixth submission within 15 minutes is rate limited'
);

RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SELECT is(
  public.create_ticket_rate_limited(
    '75555555-5555-4555-8555-555555555555',
    'Daily rate user',
    'Daily limit ticket',
    'Rate limit fixture',
    'bug',
    'normal'
  ),
  NULL::uuid,
  'the 20-per-day ticket limit remains enforced'
);

SELECT * FROM finish();
ROLLBACK;
