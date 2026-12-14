'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  FINGERPRINT_FORMAT_VERSION,
  createManifestDigest,
  createQueryFingerprint,
  createStableSliceId,
} = require('../fingerprints');
const { MANIFEST } = require('../manifest');

const blockDefinition = MANIFEST.blocks.find((block) => block.id === 'S01');
const SCOPE_KEY = 'private.r2_image_deletions';

const BASE_INPUT = Object.freeze({
  manifestVersion: MANIFEST.version,
  blockDefinition,
  sql: 'opaque-definition-alpha',
  allowedParameterNames: ['limit', 'role'],
  parameters: { role: 'reader', limit: 10 },
  scopeKey: SCOPE_KEY,
  sliceId: createStableSliceId({ blockId: blockDefinition.id, scopeKey: SCOPE_KEY }),
  scope: { schema: 'private', relation: 'r2_image_deletions' },
  outputContract: { rowCount: 1, fields: ['total_count'] },
});

function fingerprint(overrides = {}) {
  return createQueryFingerprint({ ...BASE_INPUT, ...overrides });
}

test('fingerprints are deterministic for equivalent JSON metadata key order', () => {
  const first = fingerprint();
  const second = fingerprint({
    allowedParameterNames: ['role', 'limit'],
    parameters: { limit: 10, role: 'reader' },
    scope: { relation: 'r2_image_deletions', schema: 'private' },
    outputContract: { fields: ['total_count'], rowCount: 1 },
  });

  assert.equal(first, second);
  assert.match(first, new RegExp(`^nexa-query-fingerprint:v${FINGERPRINT_FORMAT_VERSION}:sha256:[a-f0-9]{64}$`));
});

test('exact SQL bytes affect the fingerprint without normalization', () => {
  assert.notEqual(fingerprint(), fingerprint({ sql: 'opaque-definition-alpha ' }));
  assert.notEqual(fingerprint(), fingerprint({ sql: 'opaque-definition-beta' }));
  assert.notEqual(fingerprint({ sql: 'opaque-é' }), fingerprint({ sql: 'opaque-e\u0301' }));
});

test('authorized parameter values and allow-list affect the fingerprint', () => {
  assert.notEqual(
    fingerprint(),
    fingerprint({ parameters: { role: 'reader', limit: 11 } }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({ allowedParameterNames: ['limit', 'role', 'optional'] }),
  );
  assert.throws(
    () => fingerprint({ parameters: { unauthorized: 'value' } }),
    /Unauthorized parameter/,
  );
});

test('manifest, block, scope and output contract revisions affect the fingerprint', () => {
  assert.notEqual(fingerprint(), fingerprint({ manifestVersion: '1.0.0' }));
  assert.notEqual(
    fingerprint(),
    fingerprint({
      blockDefinition: { ...blockDefinition, id: 'G01' },
      sliceId: createStableSliceId({ blockId: 'G01', scopeKey: SCOPE_KEY }),
    }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({
      blockDefinition: { ...blockDefinition, blockVersion: '1.0.1' },
    }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({
      blockDefinition: { ...blockDefinition, definitionRevision: 2 },
    }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({
      blockDefinition: { ...blockDefinition, dependencies: ['G01'] },
    }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({
      blockDefinition: {
        ...blockDefinition,
        functionalScope: { ...blockDefinition.functionalScope, description: 'revised scope' },
      },
    }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({ scope: { schema: 'private', relation: 'other_relation' } }),
  );
  assert.notEqual(
    fingerprint(),
    fingerprint({ outputContract: { rowCount: 1, fields: ['different_count'] } }),
  );
});

test('slice identity is stable for the same block and scope key', () => {
  const first = createStableSliceId({ blockId: 'R01', scopeKey: 'private.r2_image_deletions' });
  const second = createStableSliceId({ blockId: 'R01', scopeKey: 'private.r2_image_deletions' });
  const differentScope = createStableSliceId({ blockId: 'R01', scopeKey: 'private.other_table' });
  const differentBlock = createStableSliceId({ blockId: 'R02', scopeKey: 'private.r2_image_deletions' });

  assert.equal(first, second);
  assert.notEqual(first, differentScope);
  assert.notEqual(first, differentBlock);
});

test('slice identity does not depend on manifest version', () => {
  const identityAtV10 = createStableSliceId({
    blockId: 'R01',
    scopeKey: 'private.r2_image_deletions',
  });
  const identityAtV11 = createStableSliceId({
    blockId: 'R01',
    scopeKey: 'private.r2_image_deletions',
  });

  assert.equal(identityAtV10, identityAtV11);
});

test('query fingerprints bind to the matching stable slice identity', () => {
  const otherScopeKey = 'private.other_relation';
  const otherSliceId = createStableSliceId({
    blockId: blockDefinition.id,
    scopeKey: otherScopeKey,
  });

  assert.notEqual(fingerprint(), fingerprint({
    scopeKey: otherScopeKey,
    sliceId: otherSliceId,
  }));
  assert.throws(
    () => fingerprint({ sliceId: otherSliceId }),
    /does not match the block and scope key/,
  );
});

test('fingerprints reject malformed SQL Unicode and non-JSON metadata', () => {
  assert.throws(() => fingerprint({ sql: '\uD800' }), /well-formed Unicode/);
  assert.throws(() => fingerprint({ scope: { invalid: undefined } }), /JSON values/);
});

test('canonical identities reject dangerous keys, accessors and proxies without evaluating them', () => {
  let getterCalled = false;
  const accessorInput = Object.defineProperty({}, 'blockId', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'R01';
    },
  });

  assert.throws(() => createStableSliceId(accessorInput), /data properties only/);
  assert.equal(getterCalled, false);
  assert.throws(
    () => createQueryFingerprint(new Proxy({}, {})),
    /must not contain proxies/,
  );
  assert.throws(
    () => createQueryFingerprint({
      ...BASE_INPUT,
      scope: JSON.parse('{"__proto__":{"polluted":true}}'),
    }),
    /dangerous keys/,
  );
});

test('manifest digests use deterministic canonical JSON and bind the manifest version', () => {
  const first = {
    version: '1.1.0',
    nested: { alpha: 1, beta: [null, true, -0, 'é'] },
  };
  const reordered = {
    nested: { beta: [null, true, 0, 'é'], alpha: 1 },
    version: '1.1.0',
  };
  const changedVersion = { ...reordered, version: '1.0.0' };

  assert.equal(createManifestDigest(first), createManifestDigest(reordered));
  assert.notEqual(createManifestDigest(first), createManifestDigest(changedVersion));
  assert.match(createManifestDigest(first), /^nexa-manifest-digest:v1:sha256:[a-f0-9]{64}$/);
  assert.throws(
    () => createManifestDigest(JSON.parse('{"constructor":1}')),
    /dangerous keys/,
  );
});
