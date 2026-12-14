-- Enable RLS on comments table
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to INSERT their own comments
CREATE POLICY "Users can insert their own comments"
ON comments FOR INSERT
TO authenticated
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow all users to SELECT comments
CREATE POLICY "Anyone can view comments"
ON comments FOR SELECT
TO public
USING (true);

-- Allow users to UPDATE their own comments
CREATE POLICY "Users can update their own comments"
ON comments FOR UPDATE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
))
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow users to DELETE their own comments
CREATE POLICY "Users can delete their own comments"
ON comments FOR DELETE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));;
