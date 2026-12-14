const { timingSafeEqual } = require('node:crypto');
const {
  extractPublicKey,
  getKeyInfo,
  isLegacyImageKey,
} = require('../../server/media/_media');
const { createR2MediaStorageFromEnv, getR2Config } = require('../../server/media/_r2');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const createServiceSupabaseClientFromEnv = (env) => {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Server-only Supabase worker configuration is missing');
  }

  const { createClient } = require('@supabase/supabase-js');
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
};

const hasValidWorkerAuthorization = (header, expectedSecret) => {
  const match = /^Bearer ([^\s]+)$/.exec(header || '');
  if (!match || !expectedSecret) return false;
  const provided = Buffer.from(match[1]);
  const expected = Buffer.from(expectedSecret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
};

const isNotFoundError = (error) => (
  error?.name === 'NotFound'
  || error?.name === 'NoSuchKey'
  || error?.$metadata?.httpStatusCode === 404
);

const createR2DeletionWorker = ({
  env = process.env,
  createServiceSupabaseClient,
  createStorage = createR2MediaStorageFromEnv,
  batchSize = 5,
} = {}) => async (req, res) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!env.CRON_SECRET) {
    console.error('R2 deletion worker is missing its invocation secret');
    return res.status(503).json({ error: 'Worker is not configured' });
  }
  if (!hasValidWorkerAuthorization(req.headers.authorization, env.CRON_SECRET)) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let supabase;
  let storage;
  let publicUrl;
  try {
    supabase = typeof createServiceSupabaseClient === 'function'
      ? createServiceSupabaseClient(env)
      : createServiceSupabaseClientFromEnv(env);
    storage = createStorage(env);
    publicUrl = getR2Config(env).publicUrl;
  } catch (error) {
    console.error('R2 deletion worker configuration failed', { name: error?.name });
    return res.status(503).json({ error: 'Worker is not configured' });
  }

  let claimed;
  try {
    const { data, error } = await supabase.rpc('claim_r2_image_deletion_requests', {
      p_limit: Math.max(1, Math.min(batchSize, 5)),
    });
    if (error || !Array.isArray(data)) {
      console.error('R2 deletion worker could not claim requests', { code: error?.code });
      return res.status(503).json({ error: 'Could not load deletion requests' });
    }
    claimed = data;
  } catch (error) {
    console.error('R2 deletion worker could not claim requests', { code: error?.code });
    return res.status(503).json({ error: 'Could not load deletion requests' });
  }

  const results = await Promise.all(claimed.map(async (request) => {
    if (!UUID.test(request.request_id || '') || !UUID.test(request.lease_token || '')) {
      console.error('R2 deletion worker received an invalid lease');
      return 'deferred';
    }

    const key = extractPublicKey(request.public_url, publicUrl);
    const keyInfo = key && getKeyInfo(key);
    if (
      !key
      || storage.publicUrl(key) !== request.public_url
      || (!keyInfo && !isLegacyImageKey(key))
    ) {
      return finishRequest(supabase, request, false, 'invalid_request_url');
    }

    let deleteErrorCode = null;
    try {
      await storage.deletePublic(key);
    } catch (error) {
      if (!isNotFoundError(error)) {
        deleteErrorCode = 'r2_delete_failed';
        console.error('R2 image deletion failed', {
          name: error?.name,
          code: error?.code,
        });
      }
    }

    return finishRequest(
      supabase,
      request,
      deleteErrorCode === null,
      deleteErrorCode,
    );
  }));

  return res.status(200).json({
    processed: claimed.length,
    completed: results.filter((result) => result === 'completed').length,
    retryScheduled: results.filter((result) => result === 'retry_scheduled').length,
    failed: results.filter((result) => result === 'failed').length,
    deferred: results.filter((result) => result === 'deferred' || result === 'lease_lost').length,
  });
};

const finishRequest = async (supabase, request, succeeded, errorCode) => {
  try {
    const { data, error } = await supabase.rpc('finish_r2_image_deletion_request', {
      p_request_id: request.request_id,
      p_lease_token: request.lease_token,
      p_succeeded: succeeded,
      p_error_code: errorCode,
    });
    if (error || !['completed', 'retry_scheduled', 'failed', 'lease_lost'].includes(data)) {
      console.error('R2 deletion worker could not finalize a request', { code: error?.code });
      return 'deferred';
    }
    return data;
  } catch (error) {
    console.error('R2 deletion worker could not finalize a request', { code: error?.code });
    return 'deferred';
  }
};

module.exports = {
  createR2DeletionWorker,
  hasValidWorkerAuthorization,
};
