const { test } = require('node:test');
const assert = require('node:assert/strict');
const mediaApi = require('./media');
const vercelConfig = require('../vercel.json');
const rootVercelConfig = require('../../vercel.json');

const makeResponse = () => ({
  headers: {},
  statusCode: null,
  setHeader(name, value) {
    this.headers[name] = value;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  end() {
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test('allows only the production, Preview, and packaged desktop origins by default', async () => {
  const previous = process.env.MEDIA_ALLOWED_ORIGINS;
  const previousVercelEnv = process.env.VERCEL_ENV;
  delete process.env.MEDIA_ALLOWED_ORIGINS;
  process.env.VERCEL_ENV = 'preview';

  try {
    for (const origin of [
      'https://nexa-strike.com',
      'https://nexa-strike-mbktdm3te-axel4.vercel.app',
      'http://127.0.0.1:43127',
    ]) {
      const req = { method: 'OPTIONS', headers: { origin } };
      const res = makeResponse();
      await mediaApi(req, res);
      assert.equal(res.statusCode, 204);
      assert.equal(res.headers['Access-Control-Allow-Origin'], origin);
      assert.equal(res.headers['Access-Control-Allow-Methods'], 'POST, OPTIONS');
      assert.equal(res.headers['Access-Control-Allow-Headers'], 'Authorization, Content-Type');
      assert.equal(res.headers['Access-Control-Max-Age'], '600');
    }

    for (const origin of [
      '*',
      'https://other-project.vercel.app',
      'https://nexa-strike-mbktdm3te-axel4.vercel.app.evil.example',
    ]) {
      const req = { method: 'OPTIONS', headers: { origin } };
      const res = makeResponse();
      await mediaApi(req, res);
      assert.equal(res.statusCode, 403);
      assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
    }
  } finally {
    if (previous === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previous;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});

test('allows Preview CORS without bypassing authentication or method checks', async () => {
  const previousVercelEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'preview';
  const origin = 'https://nexa-strike-mbktdm3te-axel4.vercel.app';

  try {
    const getRes = makeResponse();
    await mediaApi({ method: 'GET', headers: { origin } }, getRes);
    assert.equal(getRes.statusCode, 405);
    assert.equal(getRes.headers.Allow, 'POST');
    assert.equal(getRes.headers['Access-Control-Allow-Origin'], origin);

    const postRes = makeResponse();
    await mediaApi({ method: 'POST', headers: { origin }, body: {} }, postRes);
    assert.equal(postRes.statusCode, 401);
    assert.equal(postRes.headers['Access-Control-Allow-Origin'], origin);

    const postWithoutOriginRes = makeResponse();
    await mediaApi({ method: 'POST', headers: {}, body: {} }, postWithoutOriginRes);
    assert.equal(postWithoutOriginRes.statusCode, 401);

    for (const method of ['GET', 'PUT']) {
      const res = makeResponse();
      await mediaApi({ method, headers: {} }, res);
      assert.equal(res.statusCode, 405);
      assert.equal(res.headers.Allow, 'POST');
    }
  } finally {
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});

test('allows the configured current Preview origin as an exact CORS origin', async () => {
  const previous = process.env.MEDIA_ALLOWED_ORIGINS;
  const previousVercelEnv = process.env.VERCEL_ENV;
  const origin = 'https://nexa-strike-git-integrate-r2-routing-migration-axel4.vercel.app';
  process.env.MEDIA_ALLOWED_ORIGINS = `https://nexa-strike.com,${origin}`;
  process.env.VERCEL_ENV = 'preview';

  try {
    const allowedResponse = makeResponse();
    await mediaApi({ method: 'OPTIONS', headers: { origin } }, allowedResponse);
    assert.equal(allowedResponse.statusCode, 204);
    assert.equal(allowedResponse.headers['Access-Control-Allow-Origin'], origin);

    const deniedResponse = makeResponse();
    await mediaApi({
      method: 'OPTIONS',
      headers: { origin: 'https://other-preview.vercel.app' },
    }, deniedResponse);
    assert.equal(deniedResponse.statusCode, 403);
    assert.equal(deniedResponse.headers['Access-Control-Allow-Origin'], undefined);
  } finally {
    if (previous === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previous;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});

test('production Vercel deployments reject Preview origins even when configured', async () => {
  const previous = process.env.MEDIA_ALLOWED_ORIGINS;
  const previousVercelEnv = process.env.VERCEL_ENV;
  const previewOrigin = 'https://nexa-strike-git-integrate-r2-routing-migration-axel4.vercel.app';
  process.env.MEDIA_ALLOWED_ORIGINS = `https://nexa-strike.com,${previewOrigin},http://127.0.0.1:43127`;
  process.env.VERCEL_ENV = 'production';

  try {
    const previewResponse = makeResponse();
    await mediaApi({ method: 'OPTIONS', headers: { origin: previewOrigin } }, previewResponse);
    assert.equal(previewResponse.statusCode, 403);
    assert.equal(previewResponse.headers['Access-Control-Allow-Origin'], undefined);

    for (const origin of ['https://nexa-strike.com', 'http://127.0.0.1:43127']) {
      const response = makeResponse();
      await mediaApi({ method: 'OPTIONS', headers: { origin } }, response);
      assert.equal(response.statusCode, 204);
      assert.equal(response.headers['Access-Control-Allow-Origin'], origin);
    }
  } finally {
    if (previous === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previous;
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previousVercelEnv;
  }
});

test('rejects wildcard entries in the configured origin allowlist', async () => {
  const previous = process.env.MEDIA_ALLOWED_ORIGINS;

  try {
    for (const configuredOrigin of ['*', 'https://*.vercel.app']) {
      process.env.MEDIA_ALLOWED_ORIGINS = configuredOrigin;
      const res = makeResponse();
      await mediaApi({
        method: 'OPTIONS',
        headers: { origin: 'https://other-project.vercel.app' },
      }, res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
    }
  } finally {
    if (previous === undefined) delete process.env.MEDIA_ALLOWED_ORIGINS;
    else process.env.MEDIA_ALLOWED_ORIGINS = previous;
  }
});

test('keeps the media handler auto-detectable outside the SPA rewrite', () => {
  assert.equal(typeof mediaApi, 'function');
  assert.equal(vercelConfig.outputDirectory, 'build');
  assert.equal(vercelConfig.builds, undefined);
  assert.ok(vercelConfig.rewrites.every(
    ({ source }) => source.includes('(?!_vercel/|api/)'),
  ));
  assert.ok(rootVercelConfig.rewrites.every(
    ({ source }) => source.includes('(?!_vercel/|api/)'),
  ));
});
