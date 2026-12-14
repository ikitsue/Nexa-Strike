-- Restrictive fences keep older permissive Storage policies from granting writes
-- to the utility-points bucket to anonymous or non-admin clients.
CREATE POLICY "utility points anonymous insert fence"
ON storage.objects
AS RESTRICTIVE
FOR INSERT
TO anon
WITH CHECK (bucket_id <> 'utility-points');

CREATE POLICY "utility points anonymous update fence"
ON storage.objects
AS RESTRICTIVE
FOR UPDATE
TO anon
USING (bucket_id <> 'utility-points')
WITH CHECK (bucket_id <> 'utility-points');

CREATE POLICY "utility points anonymous delete fence"
ON storage.objects
AS RESTRICTIVE
FOR DELETE
TO anon
USING (bucket_id <> 'utility-points');

CREATE POLICY "utility points authenticated insert fence"
ON storage.objects
AS RESTRICTIVE
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id <> 'utility-points'
  OR (SELECT private.is_admin())
);

CREATE POLICY "utility points authenticated update fence"
ON storage.objects
AS RESTRICTIVE
FOR UPDATE
TO authenticated
USING (
  bucket_id <> 'utility-points'
  OR (SELECT private.is_admin())
)
WITH CHECK (
  bucket_id <> 'utility-points'
  OR (SELECT private.is_admin())
);

CREATE POLICY "utility points authenticated delete fence"
ON storage.objects
AS RESTRICTIVE
FOR DELETE
TO authenticated
USING (
  bucket_id <> 'utility-points'
  OR (SELECT private.is_admin())
);

CREATE POLICY "active admins can insert utility-point storage objects"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'utility-points'
  AND (SELECT private.is_admin())
);

CREATE POLICY "active admins can update utility-point storage objects"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'utility-points'
  AND (SELECT private.is_admin())
)
WITH CHECK (
  bucket_id = 'utility-points'
  AND (SELECT private.is_admin())
);

CREATE POLICY "active admins can delete utility-point storage objects"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'utility-points'
  AND (SELECT private.is_admin())
);;
