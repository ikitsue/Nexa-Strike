-- Drop the broad SELECT policy that allows listing
DROP POLICY "Anyone can view utility-points" ON storage.objects;

-- Note: Public buckets still allow direct URL access to files without this policy;
