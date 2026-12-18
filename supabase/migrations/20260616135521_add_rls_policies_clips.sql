-- Enable RLS on clips table
ALTER TABLE clips ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to INSERT their own clips
CREATE POLICY "Users can insert their own clips"
ON clips FOR INSERT
TO authenticated
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow all users to SELECT clips
CREATE POLICY "Anyone can view clips"
ON clips FOR SELECT
TO public
USING (true);

-- Allow users to UPDATE their own clips
CREATE POLICY "Users can update their own clips"
ON clips FOR UPDATE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
))
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow users to DELETE their own clips
CREATE POLICY "Users can delete their own clips"
ON clips FOR DELETE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));;
