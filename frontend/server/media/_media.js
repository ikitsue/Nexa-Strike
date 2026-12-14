const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const {
  MAX_IMAGE_SIZE,
  PUBLIC_IMAGE_URL,
  STAGING_CACHE_CONTROL,
  UPLOAD_URL_TTL_SECONDS,
  IMAGE_SANITIZER_VERSION,
  createR2MediaStorageFromEnv,
  getAllowedImage,
  IMAGE_TYPES,
} = require('./_r2');
const { ImageSanitizationError, isValidImage, sanitizeImage } = require('./_image');
const parseBearerToken = (header) => {
  const match = /^Bearer ([^\s]+)$/.exec(header || '');
  return match ? match[1] : null;
};

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

const getKeyInfo = (key) => {
  const patterns = [
    ['map', new RegExp(`^maps/(${UUID})/(${UUID})\\.(jpg|jpeg|png|gif|webp)$`, 'i')],
    ['utility', new RegExp(`^utility-points/[1-9]\\d{0,8}/(${UUID})/(${UUID})\\.(jpg|jpeg|png|gif|webp)$`, 'i')],
    ['line', new RegExp(`^utility-points/line-images/(${UUID})/(${UUID})\\.(jpg|jpeg|png|gif|webp)$`, 'i')],
    ['clip', new RegExp(`^clips/images/(${UUID})/(${UUID})\\.(jpg|jpeg|png|gif|webp)$`, 'i')],
  ];
  for (const [kind, pattern] of patterns) {
    const match = pattern.exec(key);
    if (match) return { kind, ownerId: match[1] };
  }
  return null;
};

const isLegacyImageKey = (key) => {
  const segments = key.split('/');
  return segments.length >= 3
    && segments[0] === 'legacy'
    && ['maps', 'utility-points', 'clips', 'users'].includes(segments[1])
    && segments.every((segment) => segment && segment !== '.' && segment !== '..')
    && Boolean(IMAGE_TYPES[path.extname(key).toLowerCase()])
    && key.length <= 1024;
};

const extractPublicKey = (value, publicUrl) => {
  if (typeof value !== 'string') return null;

  try {
    const base = new URL(publicUrl);
    const candidate = new URL(value);
    const basePath = base.pathname.replace(/\/+$/, '');
    if (candidate.origin !== base.origin || candidate.search || candidate.hash) return null;
    if (!candidate.pathname.startsWith(`${basePath}/`)) return null;

    const key = candidate.pathname
      .slice(basePath.length + 1)
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
    if (key.split('/').some((segment) => !segment || segment === '.' || segment === '..')) return null;
    return key;
  } catch {
    return null;
  }
};

const isNotFoundError = (error) => (
  error?.name === 'NotFound'
  || error?.name === 'NoSuchKey'
  || error?.$metadata?.httpStatusCode === 404
);

const isPreconditionFailedError = (error) => (
  error?.name === 'PreconditionFailed'
  || error?.$metadata?.httpStatusCode === 412
);

const getProviderHttpStatus = (error) => {
  const status = error?.$metadata?.httpStatusCode;
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
};

const classifyR2Error = (error) => {
  const status = getProviderHttpStatus(error);
  if (status >= 400 && status < 500) return 'http_4xx';
  if (status >= 500) return 'http_5xx';
  return 'transport_or_unknown';
};

const logPutRecovery = (event, putError, verificationError) => {
  const verificationResult = {
    PUT_ERROR_PUBLIC_VERIFIED: 'valid',
    PUT_ERROR_PUBLIC_MISSING: 'missing',
    PUT_ERROR_PUBLIC_INVALID: 'invalid',
    PUT_ERROR_PUBLIC_UNVERIFIABLE: 'unverifiable',
  }[event];
  const details = {
    event,
    initialErrorClass: classifyR2Error(putError),
    verificationResult,
  };
  const putStatus = getProviderHttpStatus(putError);
  if (putStatus !== null) details.initialProviderStatus = putStatus;
  if (verificationError) {
    details.verificationErrorClass = classifyR2Error(verificationError);
    const verificationStatus = getProviderHttpStatus(verificationError);
    if (verificationStatus !== null) details.verificationProviderStatus = verificationStatus;
  }

  const log = event === 'PUT_ERROR_PUBLIC_VERIFIED' ? console.warn : console.error;
  log('R2 ambiguous PUT recovery', details);
};

const getPublicImageStatus = async ({
  storage,
  key,
  expectedType,
  stagingKeyHash,
  expectedHash,
  validateImage = isValidImage,
}) => {
  let metadata;
  try {
    metadata = await storage.headPublic(key);
  } catch (error) {
    if (isNotFoundError(error)) return 'missing';
    throw error;
  }

  const validMetadata = Number.isSafeInteger(metadata.ContentLength)
    && metadata.ContentLength > 0
    && metadata.ContentLength <= MAX_IMAGE_SIZE
    && metadata.ContentType === expectedType
    && metadata.Metadata?.stagingkeysha256 === stagingKeyHash
    && metadata.Metadata?.sanitizerversion === IMAGE_SANITIZER_VERSION
    && /^[a-f0-9]{64}$/i.test(metadata.Metadata?.sha256 || '');
  if (!validMetadata) return 'invalid';

  const bytes = await storage.readPublicImage(key);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (
    bytes.length !== metadata.ContentLength
    || sha256 !== metadata.Metadata.sha256
    || (expectedHash && sha256 !== expectedHash)
    || !await validateImage(bytes, expectedType)
  ) {
    return 'invalid';
  }
  return 'valid';
};

const createMediaHandler = ({
  env = process.env,
  createSupabaseClient,
  createStorage = createR2MediaStorageFromEnv,
  validatePublicImage = isValidImage,
  consumeRateLimit = async (supabase) => {
    const { data, error } = await supabase.rpc('consume_r2_upload_rate_limit');
    if (error) throw error;
    return data === true;
  },
} = {}) => async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = parseBearerToken(req.headers.authorization);
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  const supabaseUrl = env.SUPABASE_URL;
  const supabaseAnonKey = env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('Media API is missing Supabase server configuration');
    return res.status(503).json({ error: 'Media service is not configured' });
  }
  if (typeof createSupabaseClient !== 'function') {
    ({ createClient: createSupabaseClient } = require('@supabase/supabase-js'));
  }

  let supabase;
  let user;
  let profile;
  try {
    supabase = createSupabaseClient(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    user = data.user;

    const { data: profileResult, error: profileError } = await supabase.rpc('get_my_profile');
    if (profileError) {
      console.error('Media API could not resolve the authenticated profile', {
        code: profileError.code,
      });
      return res.status(403).json({ error: 'User profile is unavailable' });
    }
    if (
      profileResult?.status !== 'resolved'
      || !profileResult.profile
      || !['admin', 'user'].includes(profileResult.profile.role)
      || typeof profileResult.profile.banned !== 'boolean'
    ) {
      console.error('Media API profile resolution did not return an authorized profile', {
        status: profileResult?.status,
      });
      return res.status(403).json({ error: 'User profile is unavailable' });
    }
    profile = profileResult.profile;
  } catch (error) {
    console.error('Media API authentication failed', { name: error?.name, code: error?.code });
    return res.status(503).json({ error: 'Authentication service unavailable' });
  }

  if (profile.banned) return res.status(403).json({ error: 'Account is not permitted to upload media' });

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid request body' });
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  if (body.action === 'discard') {
    const keyInfo = typeof body.key === 'string' ? getKeyInfo(body.key) : null;
    if (!keyInfo || keyInfo.ownerId !== user.id) {
      return res.status(400).json({ error: 'Invalid staged image upload' });
    }

    try {
      await createStorage(env).deleteStaging(body.key);
      return res.status(200).json({
        deleted: true,
        r2Cleanup: { status: 'completed' },
      });
    } catch (error) {
      if (isNotFoundError(error)) {
        return res.status(200).json({
          deleted: true,
          r2Cleanup: { status: 'completed' },
        });
      }
      console.error('R2 staged image cleanup failed', { name: error?.name, code: error?.code });
      return res.status(503).json({
        error: 'Could not clean up staged image',
        deleted: false,
        r2Cleanup: { status: 'not_performed' },
      });
    }
  }

  if (body.action === 'delete') {
    const publicKey = extractPublicKey(body.url, PUBLIC_IMAGE_URL);
    const canonicalUrl = publicKey
      ? `${PUBLIC_IMAGE_URL}/${publicKey.split('/').map(encodeURIComponent).join('/')}`
      : null;
    if (
      !publicKey
      || body.url !== canonicalUrl
      || (!getKeyInfo(publicKey) && !isLegacyImageKey(publicKey))
    ) {
      return res.status(400).json({ error: 'Invalid public image URL' });
    }

    try {
      const { data, error } = await supabase.rpc('request_r2_image_deletion', {
        p_url: body.url,
      });
      if (error) {
        console.error('R2 image deletion request failed', { code: error.code });
        if (error.code === '42501') {
          return res.status(403).json({ error: 'Not authorized to delete this image' });
        }
        if (error.code === '22023') {
          return res.status(400).json({ error: 'Invalid public image URL' });
        }
        return res.status(503).json({ error: 'Could not request image deletion' });
      }

      if (
        !data
        || !['pending', 'processing', 'completed', 'referenced'].includes(data.status)
        || (data.request_id != null && typeof data.request_id !== 'string')
      ) {
        console.error('R2 image deletion request returned an invalid result');
        return res.status(503).json({ error: 'Could not confirm image deletion status' });
      }

      return res.status(200).json({
        status: data.status,
        requestId: data.request_id || undefined,
        deleted: data.status === 'completed',
        r2Cleanup: { status: data.status },
      });
    } catch (error) {
      console.error('R2 image deletion request failed', { name: error?.name, code: error?.code });
      return res.status(503).json({ error: 'Could not request image deletion' });
    }
  }

  if (
    env.VERCEL_ENV === 'preview'
    && ['presign', 'complete'].includes(body.action)
  ) {
    return res.status(503).json({
      error: 'R2 image publication is disabled in Preview deployments',
      code: 'R2_PREVIEW_PUBLICATION_DISABLED',
    });
  }

  const requireAdmin = (kind) => {
    if (kind !== 'clip' && profile.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return false;
    }
    return true;
  };

  if (body.action === 'presign') {
    const kind = body.kind;
    if (!['map', 'utility', 'line', 'clip'].includes(kind)) {
      return res.status(400).json({ error: 'Unsupported image type' });
    }
    if (!requireAdmin(kind)) return undefined;

    const image = getAllowedImage({
      extension: body.extension,
      contentType: body.contentType,
      size: body.size,
    });
    if (!image) return res.status(400).json({ error: 'Unsupported or invalid image file' });

    const mapId = body.mapId == null ? null : String(body.mapId);
    if (kind === 'utility' && mapId && !/^[1-9]\d{0,8}$/.test(mapId)) {
      return res.status(400).json({ error: 'Invalid map identifier' });
    }
    if (kind === 'utility' && !mapId) {
      return res.status(400).json({ error: 'Map identifier is required' });
    }
    try {
      if (!await consumeRateLimit(supabase, user.id)) {
        return res.status(429).json({ error: 'Upload limit reached. Try again later.' });
      }
    } catch (error) {
      console.error('Global image upload rate limit failed', { code: error?.code });
      return res.status(503).json({ error: 'Upload service is temporarily unavailable' });
    }

    const id = randomUUID();
    const keyPrefix = {
      map: 'maps',
      utility: `utility-points/${mapId}`,
      line: 'utility-points/line-images',
      clip: 'clips/images',
    }[kind];
    const key = `${keyPrefix}/${user.id}/${id}${image.extension}`;

    try {
      const storage = createStorage(env);
      const uploadUrl = await storage.presign({
        key,
        contentType: image.contentType,
        size: body.size,
      });
      return res.status(200).json({
        uploadUrl,
        key,
        headers: {
          'Content-Type': image.contentType,
          'Cache-Control': STAGING_CACHE_CONTROL,
          'If-None-Match': '*',
        },
        expiresIn: UPLOAD_URL_TTL_SECONDS,
      });
    } catch (error) {
      console.error('R2 upload URL generation failed', { name: error?.name, code: error?.code });
      return res.status(503).json({ error: 'Could not prepare image upload' });
    }
  }

  if (body.action === 'complete') {
    const key = body.key;
    const keyInfo = typeof key === 'string' ? getKeyInfo(key) : null;
    if (!keyInfo) return res.status(400).json({ error: 'Invalid image upload' });
    const { kind } = keyInfo;
    if (keyInfo.ownerId !== user.id) {
      return res.status(403).json({ error: 'Image upload is not owned by this user' });
    }
    if (!requireAdmin(kind)) return undefined;

    try {
      const storage = createStorage(env);
      const extension = path.extname(key).toLowerCase();
      const expectedType = IMAGE_TYPES[extension];
      if (!expectedType) return res.status(400).json({ error: 'Invalid image upload' });

      const publicKey = storage.publicKey(key);
      const stagingKeyHash = createHash('sha256').update(key).digest('hex');
      let metadata;
      try {
        metadata = await storage.headStaging(key);
      } catch (error) {
        if (!isNotFoundError(error)) throw error;

        const publishedStatus = await getPublicImageStatus({
          storage,
          key: publicKey,
          expectedType,
          stagingKeyHash,
          validateImage: validatePublicImage,
        });
        if (publishedStatus === 'valid') {
          return res.status(200).json({ key: publicKey, url: storage.publicUrl(publicKey) });
        }
        if (publishedStatus === 'invalid') {
          return res.status(503).json({
            error: 'Could not verify published image; no R2 cleanup was performed',
            r2Cleanup: { status: 'not_performed' },
          });
        }
        return res.status(404).json({ error: 'Staged image was not found' });
      }

      const validSize = Number.isSafeInteger(metadata.ContentLength)
        && metadata.ContentLength > 0
        && metadata.ContentLength <= MAX_IMAGE_SIZE;
      if (!validSize || metadata.ContentType !== expectedType) {
        return res.status(400).json({
          error: 'Uploaded file is not a supported image; staged object was not deleted',
          r2Cleanup: { status: 'not_performed' },
        });
      }

      const stagedBytes = await storage.readStagingImage(key);
      if (stagedBytes.length !== metadata.ContentLength) {
        return res.status(400).json({
          error: 'Uploaded file is not a supported image; staged object was not deleted',
          r2Cleanup: { status: 'not_performed' },
        });
      }

      let sanitized;
      try {
        sanitized = await sanitizeImage(stagedBytes, expectedType);
      } catch (error) {
        if (!(error instanceof ImageSanitizationError)) throw error;
        if (error.code === 'IMAGE_REENCODE_FAILED') {
          console.error('R2 image sanitization failed', { code: error.code });
        }
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          r2Cleanup: { status: 'not_performed' },
        });
      }

      const sha256 = createHash('sha256').update(sanitized.bytes).digest('hex');
      const successBody = () => ({
        key: publicKey,
        url: storage.publicUrl(publicKey),
        r2Cleanup: { status: 'not_performed' },
      });
      try {
        await storage.putPublic({
          key: publicKey,
          bytes: sanitized.bytes,
          contentType: sanitized.contentType,
          sha256,
          stagingKeyHash,
          sanitizerVersion: IMAGE_SANITIZER_VERSION,
        });
      } catch (error) {
        if (!isPreconditionFailedError(error)) {
          let publishedStatus;
          try {
            publishedStatus = await getPublicImageStatus({
              storage,
              key: publicKey,
              expectedType,
              stagingKeyHash,
              expectedHash: sha256,
              validateImage: validatePublicImage,
            });
          } catch (verificationError) {
            logPutRecovery('PUT_ERROR_PUBLIC_UNVERIFIABLE', error, verificationError);
            return res.status(503).json({
              error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
              r2Cleanup: { status: 'not_performed' },
            });
          }

          if (publishedStatus === 'valid') {
            logPutRecovery('PUT_ERROR_PUBLIC_VERIFIED', error);
            return res.status(200).json(successBody());
          }

          logPutRecovery(
            publishedStatus === 'missing'
              ? 'PUT_ERROR_PUBLIC_MISSING'
              : 'PUT_ERROR_PUBLIC_INVALID',
            error,
          );
          return res.status(503).json({
            error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
            r2Cleanup: { status: 'not_performed' },
          });
        }
      }

      const publishedStatus = await getPublicImageStatus({
        storage,
        key: publicKey,
        expectedType,
        stagingKeyHash,
        expectedHash: sha256,
        validateImage: validatePublicImage,
      });
      if (publishedStatus !== 'valid') {
        return res.status(503).json({
          error: 'Could not verify published image; no R2 cleanup was performed',
          r2Cleanup: { status: 'not_performed' },
        });
      }
      return res.status(200).json(successBody());
    } catch (error) {
      console.error('R2 image verification failed', { name: error?.name, code: error?.code });
      return res.status(503).json({
        error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
        r2Cleanup: { status: 'not_performed' },
      });
    }
  }

  return res.status(400).json({ error: 'Unsupported media action' });
};

module.exports = {
  createMediaHandler,
  extractPublicKey,
  getKeyInfo,
  isLegacyImageKey,
};
