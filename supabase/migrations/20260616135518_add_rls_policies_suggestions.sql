-- Enable RLS on suggestions table
ALTER TABLE suggestions ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to INSERT their own suggestions
CREATE POLICY "Users can insert their own suggestions"
ON suggestions FOR INSERT
TO authenticated
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow all users to SELECT suggestions
CREATE POLICY "Anyone can view suggestions"
ON suggestions FOR SELECT
TO public
USING (true);

-- Allow users to UPDATE their own suggestions
CREATE POLICY "Users can update their own suggestions"
ON suggestions FOR UPDATE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
))
WITH CHECK (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));

-- Allow users to DELETE their own suggestions
CREATE POLICY "Users can delete their own suggestions"
ON suggestions FOR DELETE
TO authenticated
USING (user_id = (
  SELECT id FROM users WHERE email = auth.jwt() ->> 'email'
));;
