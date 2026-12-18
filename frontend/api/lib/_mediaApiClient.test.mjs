import assert from 'node:assert/strict';
import test from 'node:test';
import { requestMediaApi, resolveMediaApiUrl } from '../../../shared/mediaApiClient.mjs';

const LOCAL_DEVELOPMENT = {
  mode: 'development',
  isDevelopmentServer: true,
  isProductionBuild: false,
  runtimeOrigin: 'http://localhost:3001',
};

const PRODUCTION_BUILD = {
  mode: 'production',
  isDevelopmentServer: false,
  isProductionBuild: true,
  runtimeOrigin: 'https://nexa-strike.com',
};

test('requires an explicit URL and environment', () => {
  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'local',
    url: '',
  }), /configuration is invalid/);
});

test('accepts loopback HTTP only in explicit local mode', () => {
  assert.equal(resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'local',
    url: 'http://127.0.0.1:43127/api/media',
  }), 'http://127.0.0.1:43127/api/media');
  assert.equal(resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'local',
    url: 'http://localhost:3001/api/media',
  }), 'http://localhost:3001/api/media');
  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'local',
    url: 'http://api.example.test/api/media',
  }), /configuration is invalid/);
  assert.equal(resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'staging',
    url: 'https://staging.example.test/api/media',
    allowedOrigins: 'https://staging.example.test',
  }), 'https://staging.example.test/api/media');
});

test('rejects malformed, noncanonical, and remote HTTP endpoints', () => {
  for (const url of [
    'not a URL',
    'http://api.example.test/api/media',
    'https://user:pass@api.example.test/api/media',
    'https://api.example.test/api/media?redirect=elsewhere',
    'https://api.example.test/api/media#fragment',
    'https://API.example.test/api/media',
    'https://api.example.test/api%2Fmedia',
    'https://api.example.test/api/%2e%2e/api/media',
    'https://api.example.test:443/api/media',
    'https://api.example.test/api/media/',
    'https://api.example.test/other',
  ]) {
    assert.throws(() => resolveMediaApiUrl({
      ...LOCAL_DEVELOPMENT,
      environment: 'staging',
      url,
      allowedOrigins: 'https://api.example.test',
    }), /configuration is invalid/);
  }

  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'local',
    url: 'http://localhost:80/api/media',
  }), /configuration is invalid/);
});

test('requires an exact HTTPS origin allowlist for staging', () => {
  const configuration = {
    ...LOCAL_DEVELOPMENT,
    environment: 'staging',
    url: 'https://staging.example.test/api/media',
    allowedOrigins: 'https://staging.example.test',
  };
  assert.equal(resolveMediaApiUrl(configuration), configuration.url);
  assert.throws(() => resolveMediaApiUrl({
    ...configuration,
    allowedOrigins: 'https://other.example.test',
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...configuration,
    allowedOrigins: 'https://*.example.test',
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...configuration,
    url: 'https://nexa-strike.com/api/media',
    allowedOrigins: 'https://nexa-strike.com',
  }), /configuration is invalid/);
});

test('requires an explicit production build for the canonical production endpoint', () => {
  const productionUrl = 'https://nexa-strike.com/api/media';
  assert.equal(resolveMediaApiUrl({
    ...PRODUCTION_BUILD,
    environment: 'production',
    url: productionUrl,
  }), productionUrl);
  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    environment: 'production',
    url: productionUrl,
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...PRODUCTION_BUILD,
    runtimeOrigin: 'http://127.0.0.1:43127',
    environment: 'production',
    url: productionUrl,
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...PRODUCTION_BUILD,
    environment: 'staging',
    url: productionUrl,
    allowedOrigins: 'https://nexa-strike.com',
  }), /configuration is invalid/);
});

test('rejects contradictory Vite mode and build flags', () => {
  assert.throws(() => resolveMediaApiUrl({
    ...LOCAL_DEVELOPMENT,
    isProductionBuild: true,
    environment: 'local',
    url: 'http://localhost:3001/api/media',
  }), /configuration is invalid/);
  assert.throws(() => resolveMediaApiUrl({
    ...PRODUCTION_BUILD,
    mode: 'development',
    environment: 'production',
    url: 'https://nexa-strike.com/api/media',
  }), /configuration is invalid/);
});

test('rejects destinations before retrieving or sending a bearer token', async () => {
  let tokenRequests = 0;
  let fetchRequests = 0;
  await assert.rejects(requestMediaApi({
    configuration: {
      ...LOCAL_DEVELOPMENT,
      environment: 'local',
      url: 'https://foreign.example.test/api/media',
    },
    getAccessToken: async () => {
      tokenRequests += 1;
      return 'token-must-not-be-read';
    },
    payload: { action: 'presign' },
    fetchImpl: async () => {
      fetchRequests += 1;
      return { ok: true, json: async () => ({}) };
    },
  }), /configuration is invalid/);
  assert.equal(tokenRequests, 0);
  assert.equal(fetchRequests, 0);
});

test('rejects production from a development server before retrieving the bearer token', async () => {
  let tokenRequests = 0;
  let fetchRequests = 0;
  await assert.rejects(requestMediaApi({
    configuration: {
      ...LOCAL_DEVELOPMENT,
      environment: 'production',
      url: 'https://nexa-strike.com/api/media',
    },
    getAccessToken: async () => {
      tokenRequests += 1;
      return 'token-must-not-be-read';
    },
    payload: { action: 'presign' },
    fetchImpl: async () => {
      fetchRequests += 1;
      return { ok: true, json: async () => ({}) };
    },
  }), /configuration is invalid/);
  assert.equal(tokenRequests, 0);
  assert.equal(fetchRequests, 0);
});

test('sets redirect:error on the authenticated media request', async () => {
  let observedRedirectMode;
  await assert.rejects(requestMediaApi({
    configuration: {
      ...PRODUCTION_BUILD,
      environment: 'production',
      url: 'https://nexa-strike.com/api/media',
    },
    getAccessToken: async () => 'test-token',
    payload: { action: 'presign' },
    fetchImpl: async (_url, options) => {
      observedRedirectMode = options.redirect;
      throw new TypeError('Redirect rejected');
    },
  }), /Media service is unavailable/);
  assert.equal(observedRedirectMode, 'error');
});

test('preserves a pending deletion response instead of reporting completion', async () => {
  const pendingResponse = {
    success: true,
    status: 'pending',
    requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  };
  const result = await requestMediaApi({
    configuration: {
      ...PRODUCTION_BUILD,
      environment: 'production',
      url: 'https://nexa-strike.com/api/media',
    },
    getAccessToken: async () => 'test-token',
    payload: { action: 'delete', url: 'https://images.example.test/image.png' },
    fetchImpl: async () => ({
      ok: true,
      status: 202,
      json: async () => pendingResponse,
    }),
  });

  assert.deepEqual(result, pendingResponse);
});

test('surfaces the explicit disabled-deletion response', async () => {
  await assert.rejects(requestMediaApi({
    configuration: {
      ...PRODUCTION_BUILD,
      environment: 'production',
      url: 'https://nexa-strike.com/api/media',
    },
    getAccessToken: async () => 'test-token',
    payload: { action: 'delete', url: 'https://images.example.test/image.png' },
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        error: 'R2 image deletion is temporarily disabled; no R2 object was deleted',
        code: 'R2_DELETION_DISABLED',
        deleted: false,
      }),
    }),
  }), /R2 image deletion is temporarily disabled; no R2 object was deleted/);
});
