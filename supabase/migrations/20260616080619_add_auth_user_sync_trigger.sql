
-- Create function to sync auth users to public.users table
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.users (email, username, role)
  VALUES (new.email, COALESCE(new.raw_user_meta_data->>'username', SPLIT_PART(new.email, '@', 1)), 'user')
  ON CONFLICT (email) DO NOTHING;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Create trigger on auth.users
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Create RLS policy to allow authenticated users to insert their own profile
CREATE POLICY "Users can insert their own profile"
  ON public.users
  FOR INSERT
  WITH CHECK (true);

-- Create RLS policy to allow authenticated users to read user data
CREATE POLICY "Allow users to read user data"
  ON public.users
  FOR SELECT
  USING (true);
;
