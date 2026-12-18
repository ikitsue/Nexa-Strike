-- Drop the overly permissive policy
DROP POLICY "Users can insert their own profile" ON users;

-- Create a proper policy that only allows authenticated users to insert their own profile
CREATE POLICY "Users can insert their own profile"
  ON users
  FOR INSERT
  WITH CHECK (
    auth.uid()::text IS NOT NULL AND
    email = (auth.jwt() ->> 'email')
  );;
