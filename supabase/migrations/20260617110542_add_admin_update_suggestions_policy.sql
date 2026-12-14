CREATE POLICY "Admins can update any suggestion"
  ON suggestions
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  );;
