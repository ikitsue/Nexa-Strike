const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createR2DeletionWorker,
  hasValidWorkerAuthorization,
} = require('../../workers/r2-deletion/_r2DeletionWorker');

const USER_ID = '123e4567-e89b-42d3-a456-426614174000';
const IMAGE_URL = `https://images.nexa-strike.com/clips/images/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
const REQUEST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LEASE_TOKEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENV = {
  CRON_SECRET: 'test-worker-secret',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
  CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_BUCKET_NAME: 'nexa-images',
  R2_STAGING_ACCESS_KEY_ID: 'test-staging-access-key',
  R2_STAGING_SECRET_ACCESS_KEY: 'test-staging-secret-key',
  R2_STAGING_BUCKET_NAME: 'nexa-images-staging',
  R2_PUBLIC_KEY_SECRET: 'test-public-key-secret-that-is-long-enough',
  R2_ENDPOINT: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',
  R2_PUBLIC_URL: 'https://images.nexa-strike.com',
};

const makeResponse = () => ({
  headers: {},
  statusCode: null,
  body: null,
  setHeader(name, value) {
    this.headers[name] = value;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const makeStorage = (overrides = {}) => ({
  publicUrl: (key) => `${ENV.R2_PUBLIC_URL}/${key}`,
  deletePublic: async () => {},
  ...overrides,
});

const runWorker = async ({
  method = 'GET',
  authorization = 'Bearer test-worker-secret',
  env = ENV,
  rpc,
  storage = makeStorage(),
} = {}) => {
  const rpcCalls = [];
  const handler = createR2DeletionWorker({
    env,
    createServiceSupabaseClient: () => ({
      rpc: async (name, args) => {
        rpcCalls.push({ name, args });
        return rpc(name, args);
      },
    }),
    createStorage: () => storage,
  });
  const req = { method, headers: { authorization } };
  const res = makeResponse();
  await handler(req, res);
  return { res, rpcCalls };
};

const claimResult = (publicUrl = IMAGE_URL) => [{
  request_id: REQUEST_ID,
  public_url: publicUrl,
  lease_token: LEASE_TOKEN,
  attempt_number: 1,
}];

test('requires a constant-time bearer secret before claiming jobs', async () => {
  assert.equal(hasValidWorkerAuthorization('Bearer test-worker-secret', 'test-worker-secret'), true);
  assert.equal(hasValidWorkerAuthorization('Bearer wrong', 'test-worker-secret'), false);

  let claimed = false;
  const { res } = await runWorker({
    authorization: 'Bearer wrong',
    rpc: async () => { claimed = true; return { data: [], error: null }; },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(claimed, false);
});

test('fails closed when the cron secret is not configured', async () => {
  const { res } = await runWorker({
    env: { ...ENV, CRON_SECRET: undefined },
    rpc: async () => assert.fail('worker must not claim without its invocation secret'),
  });
  assert.equal(res.statusCode, 503);
});

test('rejects non-GET invocations', async () => {
  const { res } = await runWorker({
    method: 'POST',
    rpc: async () => assert.fail('worker must not claim with the wrong method'),
  });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, 'GET');
});

test('processes only a claimed canonical URL and finalizes that exact lease', async () => {
  const rpcCalls = [];
  let deletedKey;
  const { res } = await runWorker({
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === 'claim_r2_image_deletion_requests') {
        return { data: claimResult(), error: null };
      }
      return { data: 'completed', error: null };
    },
    storage: makeStorage({ deletePublic: async (key) => { deletedKey = key; } }),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.completed, 1);
  assert.equal(deletedKey, `clips/images/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`);
  assert.deepEqual(rpcCalls, [
    { name: 'claim_r2_image_deletion_requests', args: { p_limit: 5 } },
    {
      name: 'finish_r2_image_deletion_request',
      args: {
        p_request_id: REQUEST_ID,
        p_lease_token: LEASE_TOKEN,
        p_succeeded: true,
        p_error_code: null,
      },
    },
  ]);
});

test('treats a missing R2 object as an idempotent successful deletion', async () => {
  let finishedSuccessfully = false;
  const { res } = await runWorker({
    rpc: async (name) => {
      if (name === 'claim_r2_image_deletion_requests') {
        return { data: claimResult(), error: null };
      }
      finishedSuccessfully = true;
      return { data: 'completed', error: null };
    },
    storage: makeStorage({
      deletePublic: async () => {
        const error = new Error('not found');
        error.name = 'NoSuchKey';
        error.$metadata = { httpStatusCode: 404 };
        throw error;
      },
    }),
  });
  assert.equal(res.body.completed, 1);
  assert.equal(finishedSuccessfully, true);
});

test('records only a stable error code when R2 deletion fails', async () => {
  let finishArgs;
  const { res } = await runWorker({
    rpc: async (name, args) => {
      if (name === 'claim_r2_image_deletion_requests') {
        return { data: claimResult(), error: null };
      }
      finishArgs = args;
      return { data: 'retry_scheduled', error: null };
    },
    storage: makeStorage({
      deletePublic: async () => {
        const error = new Error('response included sensitive request metadata');
        error.code = 'AccessDenied';
        throw error;
      },
    }),
  });
  assert.equal(res.body.retryScheduled, 1);
  assert.deepEqual(finishArgs, {
    p_request_id: REQUEST_ID,
    p_lease_token: LEASE_TOKEN,
    p_succeeded: false,
    p_error_code: 'r2_delete_failed',
  });
});

test('does not delete a URL that fails canonical revalidation', async () => {
  let deleted = false;
  let finishArgs;
  const aliasedUrl = IMAGE_URL.replace('123e4567-e89b-42d3-a456-426614174001', '%31' + '23e4567-e89b-42d3-a456-426614174001');
  const { res } = await runWorker({
    rpc: async (name, args) => {
      if (name === 'claim_r2_image_deletion_requests') {
        return { data: claimResult(aliasedUrl), error: null };
      }
      finishArgs = args;
      return { data: 'failed', error: null };
    },
    storage: makeStorage({ deletePublic: async () => { deleted = true; } }),
  });
  assert.equal(res.body.failed, 1);
  assert.equal(deleted, false);
  assert.equal(finishArgs.p_error_code, 'invalid_request_url');
});

test('leaves a successful R2 deletion leased when SQL finalization fails', async () => {
  let deleted = false;
  const { res } = await runWorker({
    rpc: async (name) => (
      name === 'claim_r2_image_deletion_requests'
        ? { data: claimResult(), error: null }
        : { data: null, error: { code: '08006' } }
    ),
    storage: makeStorage({ deletePublic: async () => { deleted = true; } }),
  });
  assert.equal(deleted, true);
  assert.equal(res.body.deferred, 1);
});
