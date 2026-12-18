DROP POLICY "public can view suggestion author usernames"
ON public.users;

REVOKE SELECT (id, username)
ON TABLE public.users
FROM anon;

NOTIFY pgrst, 'reload schema';