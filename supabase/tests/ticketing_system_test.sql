BEGIN;
SELECT plan(18);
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
    '10000000-0000-0000-0000-000000000001',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-user@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_test_user"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '10000000-0000-0000-0000-000000000002',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'ticket-admin@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_test_admin"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  ),
  (
    '10000000-0000-0000-0000-000000000003',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'authenticated',
    'authenticated',
    'other-user@example.invalid',
    '',
    pg_catalog.now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"username":"ticket_test_other"}'::jsonb,
    pg_catalog.now(),
    pg_catalog.now()
  );

UPDATE public.users
SET role = 'admin'
WHERE auth_user_id = '10000000-0000-0000-0000-000000000002';

INSERT INTO public.tickets (
  owner_id, reporter_email, title, message, category, status
)
VALUES
  (
    '10000000-0000-0000-0000-000000000001',
    'ticket-user@example.invalid',
    'Ticket owned by user',
    'Original message',
    'bug',
    'resolved'
  ),
  (
    '10000000-0000-0000-0000-000000000003',
    'other-user@example.invalid',
    'Ticket owned by another user',
    'Private message',
    'account',
    'open'
  ),
  (
    NULL,
    'ticket-user@example.invalid',
    'Ticket owned by contact email',
    'Legacy contact-only ticket',
    'other',
    'open'
  );

INSERT INTO public.ticket_messages (
  ticket_id, author_id, author_email, author_role, message
)
SELECT
  id,
  '10000000-0000-0000-0000-000000000001',
  'ticket-user@example.invalid',
  'customer',
  'Original reply'
FROM public.tickets
WHERE title = 'Ticket owned by user';

SELECT set_config(
  'nexastrike.ticket_test_ticket_id',
  (SELECT id::text FROM public.tickets WHERE title = 'Ticket owned by user'),
  true
);
SELECT set_config(
  'nexastrike.ticket_test_other_ticket_id',
  (SELECT id::text FROM public.tickets WHERE title = 'Ticket owned by another user'),
  true
);

SELECT ok(
  NOT has_table_privilege('anon', 'public.tickets', 'SELECT'),
  'anonymous visitors cannot read tickets directly'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.ticket_messages', 'SELECT'),
  'anonymous visitors cannot read ticket messages'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.tickets', 'INSERT'),
  'anonymous visitors must create tickets through the CAPTCHA-verified function'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.tickets', 'INSERT'),
  'signed-in users cannot bypass ticket creation validation'
);
SELECT ok(
  has_table_privilege('authenticated', 'public.ticket_messages', 'INSERT'),
  'signed-in users can submit replies subject to row policies'
);
SELECT is(
  (
    SELECT count(*)::integer
    FROM pg_catalog.pg_policy AS policy
    WHERE policy.polrelid = 'public.ticket_messages'::regclass
      AND policy.polcmd = 'a'
      AND policy.polpermissive
      AND policy.polroles = ARRAY[pg_catalog.to_regrole('authenticated')::oid]
  ),
  1,
  'customer and administrator replies share one permissive insert policy'
);

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-0000-0000-000000000001","email":"ticket-user@example.invalid","role":"authenticated"}';

SELECT is(
  (SELECT count(*) FROM public.tickets),
  2::bigint,
  'ticket owners can see owned and verified contact-address tickets'
);
SELECT is(
  (
    SELECT count(*)
    FROM public.tickets
    WHERE owner_id IS NULL
      AND reporter_email = 'ticket-user@example.invalid'
  ),
  1::bigint,
  'the contact-email fallback remains limited to ownerless legacy tickets'
);
SELECT is(
  (SELECT count(*) FROM public.ticket_messages),
  1::bigint,
  'ticket owners can see messages on their tickets'
);
SELECT lives_ok(
  format(
    'INSERT INTO public.ticket_messages (ticket_id, author_id, author_email, author_role, message) VALUES (%L, auth.uid(), auth.email(), %L, %L)',
    current_setting('nexastrike.ticket_test_ticket_id'),
    'customer',
    'A follow-up'
  ),
  'ticket owners can reply to their own tickets'
);
SELECT is(
  (SELECT status FROM public.tickets WHERE id::text = current_setting('nexastrike.ticket_test_ticket_id')),
  'open',
  'a customer reply automatically reopens a resolved ticket'
);
SELECT throws_ok(
  format(
    'INSERT INTO public.ticket_messages (ticket_id, author_id, author_email, author_role, message) VALUES (%L, auth.uid(), auth.email(), %L, %L)',
    current_setting('nexastrike.ticket_test_ticket_id'),
    'admin',
    'Forged staff reply'
  ),
  '42501',
  NULL,
  'customers cannot forge staff replies'
);
SELECT throws_ok(
  format(
    'INSERT INTO public.ticket_messages (ticket_id, author_id, author_email, author_role, message) VALUES (%L, auth.uid(), auth.email(), %L, %L)',
    current_setting('nexastrike.ticket_test_other_ticket_id'),
    'customer',
    'Reply to another user ticket'
  ),
  '42501',
  NULL,
  'ticket participants cannot reply to tickets they cannot access'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-0000-0000-000000000003","email":"other-user@example.invalid","role":"authenticated"}';
SELECT is(
  (SELECT count(*) FROM public.tickets),
  1::bigint,
  'another user cannot read the first user ticket'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims =
  '{"sub":"10000000-0000-0000-0000-000000000002","email":"ticket-admin@example.invalid","role":"authenticated"}';
SELECT is(
  (SELECT count(*) FROM public.tickets),
  3::bigint,
  'administrators can manage all tickets'
);
SELECT is(
  (SELECT count(*) FROM public.ticket_messages),
  2::bigint,
  'administrators can read all conversation messages'
);
SELECT lives_ok(
  format(
    'INSERT INTO public.ticket_messages (ticket_id, author_id, author_email, author_role, message) VALUES (%L, auth.uid(), auth.email(), %L, %L)',
    current_setting('nexastrike.ticket_test_ticket_id'),
    'admin',
    'Staff reply'
  ),
  'administrators can reply as staff'
);
SELECT throws_ok(
  format(
    'INSERT INTO public.ticket_messages (ticket_id, author_id, author_email, author_role, message) VALUES (%L, auth.uid(), auth.email(), %L, %L)',
    current_setting('nexastrike.ticket_test_ticket_id'),
    'customer',
    'Admin reply as customer'
  ),
  '42501',
  NULL,
  'administrators cannot use the customer reply policy'
);

SELECT * FROM finish();
ROLLBACK;
