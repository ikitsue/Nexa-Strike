-- Allow anyone to view utility points
CREATE POLICY "Anyone can view utility points"
  ON utility_points
  FOR SELECT
  USING (true);

-- Allow admins to insert utility points
CREATE POLICY "Admins can insert utility points"
  ON utility_points
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  );

-- Allow admins to update utility points
CREATE POLICY "Admins can update utility points"
  ON utility_points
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
  );

-- Allow admins to delete utility points
CREATE POLICY "Admins can delete utility points"
  ON utility_points
  FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  );;
