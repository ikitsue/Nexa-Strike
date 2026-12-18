const encodeObjectPath = (objectPath) => (
  objectPath.split('/').map((segment) => encodeURIComponent(segment)).join('/')
);

export const getDesktopStoragePublicUrl = (filePath, { baseUrl, supabaseUrl }) => {
  if (!filePath) return null;
  if (/^https?:\/\//i.test(filePath)) return filePath;

  const cleanPath = filePath.replace(/^\/+|\/+$/g, '');
  if (filePath.startsWith('/') || cleanPath.startsWith('uploads/') || cleanPath.startsWith('images/')) {
    return `${baseUrl}${cleanPath}`;
  }
  if (!supabaseUrl) return null;

  const bucketPath = [
    { prefix: 'utility-points/', bucket: 'utility-points', removePrefix: true },
    { prefix: 'line-images/', bucket: 'utility-points', removePrefix: false },
    { prefix: 'maps/', bucket: 'maps', removePrefix: true },
    { prefix: 'clips/', bucket: 'clips', removePrefix: true },
  ].find(({ prefix }) => cleanPath.startsWith(prefix));
  if (bucketPath) {
    const objectPath = bucketPath.removePrefix
      ? cleanPath.slice(bucketPath.prefix.length)
      : cleanPath;
    return `${supabaseUrl}/storage/v1/object/public/${bucketPath.bucket}/${encodeObjectPath(objectPath)}`;
  }

  const inferredBucket = /^\d+\/\d+-/.test(cleanPath) ? 'utility-points' : 'maps';
  return `${supabaseUrl}/storage/v1/object/public/${inferredBucket}/${encodeObjectPath(cleanPath)}`;
};

export const getDesktopStoragePublicUrlFallbacks = (filePath, { baseUrl, supabaseUrl }) => {
  if (!filePath) return [];
  const primaryUrl = getDesktopStoragePublicUrl(filePath, { baseUrl, supabaseUrl });
  if (/^https?:\/\//i.test(filePath) || !supabaseUrl) return primaryUrl ? [primaryUrl] : [];

  const urls = [primaryUrl];
  const cleanPath = filePath.replace(/^\/+|\/+$/g, '');
  if (cleanPath.startsWith('maps/')) {
    const objectPath = cleanPath.slice('maps/'.length);
    urls.push(`${supabaseUrl}/storage/v1/object/public/utility-points/${encodeObjectPath(objectPath)}`);
  }

  if (cleanPath.startsWith('utility-points/')) {
    const objectPath = cleanPath.slice('utility-points/'.length);
    urls.push(`${supabaseUrl}/storage/v1/object/public/maps/${encodeObjectPath(objectPath)}`);
  }

  if (!cleanPath.startsWith('maps/') && !cleanPath.startsWith('utility-points/')) {
    urls.push(`${supabaseUrl}/storage/v1/object/public/utility-points/${encodeObjectPath(cleanPath)}`);
    urls.push(`${supabaseUrl}/storage/v1/object/public/maps/${encodeObjectPath(cleanPath)}`);
  }

  return urls.filter(Boolean);
};
