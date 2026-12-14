-- Allow admins to upload files to utility-points
CREATE POLICY "Admins can upload to utility-points"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'utility-points' AND
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  );

-- Allow anyone to read files from utility-points
CREATE POLICY "Anyone can view utility-points"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'utility-points');

-- Allow admins to delete files from utility-points
CREATE POLICY "Admins can delete utility-points"
  ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'utility-points' AND
    EXISTS (
      SELECT 1 FROM users WHERE users.email = (auth.jwt() ->> 'email') AND users.role = 'admin'
    )
  );;
