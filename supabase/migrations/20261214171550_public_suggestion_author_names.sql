GRANT SELECT (id, username)
ON TABLE public.users
TO anon, authenticated;

CREATE POLICY "public can view suggestion author usernames"
ON public.users
FOR SELECT
TO anon, authenticated
USING (
  id IN (
    SELECT suggestion.user_id
    FROM public.suggestions AS suggestion
  )
);

NOTIFY pgrst, 'reload schema';