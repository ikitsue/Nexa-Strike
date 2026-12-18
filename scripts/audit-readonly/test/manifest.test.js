'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  BUSINESS_RESULT,
  EXECUTION_CAPABILITY,
  EXECUTION_STATUS,
  SCOPE_ACTIVATION,
  SLICE_COVERAGE,
  SLICE_DISCOVERY_COMPLETENESS,
  SLICE_POLICY,
  SLICE_PROVENANCE,
  createSliceDescriptor,
  readSliceDescriptor,
} = require('../contracts');
const {
  classifyManifestVersion,
  MANIFEST,
  MANIFEST_VERSION,
  SUPPORTED_MANIFEST_VERSIONS,
} = require('../manifest');

const ALL_BLOCK_IDS = [
  'S01', 'S02', 'S03', 'S04', 'S05', 'S06',
  'S07', 'S08', 'S09', 'S10', 'S11', 'S12',
  'G01', 'G02',
  'R01', 'R02', 'R03', 'R04', 'R05', 'R06',
  'A01', 'A02',
];

const ACTIVE_BLOCK_IDS = [
  'S01', 'G01', 'G02', 'S11',
  'R01', 'R02', 'R03', 'R04', 'R05', 'R06',
  'A01', 'A02',
];

const EXCLUDED_BLOCK_IDS = [
  'S02', 'S03', 'S04', 'S05', 'S06',
  'S07', 'S08', 'S09', 'S10', 'S12',
];

const EXPECTED_BLOCK_VERSIONS = Object.freeze({
  S01: ['1.0.0', 1],
  S02: ['1.0.0', 1],
  S03: ['1.0.0', 1],
  S04: ['1.0.0', 1],
  S05: ['1.0.0', 1],
  S06: ['1.0.0', 1],
  S07: ['1.0.0', 1],
  S08: ['1.0.0', 1],
  S09: ['1.0.0', 1],
  S10: ['1.0.0', 1],
  S11: ['1.0.0', 1],
  S12: ['1.0.0', 1],
  G01: ['1.0.0', 1],
  G02: ['1.0.0', 1],
  R01: ['1.0.0', 1],
  R02: ['1.0.0', 1],
  R03: ['1.0.0', 1],
  R04: ['1.0.0', 1],
  R05: ['1.0.0', 1],
  R06: ['2.0.0', 2],
  A01: ['1.0.0', 1],
  A02: ['1.0.0', 1],
});

function collectObjectKeys(value, result = []) {
  if (!value || typeof value !== 'object') {
    return result;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectObjectKeys(item, result);
    }
    return result;
  }

  for (const [key, child] of Object.entries(value)) {
    result.push(key);
    collectObjectKeys(child, result);
  }
  return result;
}

function isDeeplyFrozen(value) {
  if (!value || typeof value !== 'object') {
    return true;
  }
  if (!Object.isFrozen(value)) {
    return false;
  }
  return Object.values(value).every(isDeeplyFrozen);
}

function assertAcyclic(blocks) {
  const blocksById = new Map(blocks.map((block) => [block.id, block]));
  const visiting = new Set();
  const visited = new Set();

  function visit(blockId) {
    assert.ok(blocksById.has(blockId), `Unknown dependency ${blockId}`);
    assert.ok(!visiting.has(blockId), `Dependency cycle at ${blockId}`);
    if (visited.has(blockId)) {
      return;
    }

    visiting.add(blockId);
    for (const dependency of blocksById.get(blockId).dependencies) {
      visit(dependency);
    }
    visiting.delete(blockId);
    visited.add(blockId);
  }

  for (const block of blocks) {
    visit(block.id);
  }
}

test('references the 22 historical block identifiers exactly once', () => {
  const ids = MANIFEST.blocks.map((block) => block.id);

  assert.equal(MANIFEST.version, MANIFEST_VERSION);
  assert.equal(MANIFEST_VERSION, '1.1.0');
  assert.deepEqual(SUPPORTED_MANIFEST_VERSIONS, ['1.0.0', '1.1.0']);
  assert.equal(classifyManifestVersion('1.0.0'), 'LEGACY_READ_ONLY');
  assert.equal(classifyManifestVersion(MANIFEST_VERSION), 'CURRENT');
  assert.deepEqual([...ids].sort(), [...ALL_BLOCK_IDS].sort());
  assert.equal(new Set(ids).size, ids.length);
});

test('activates only the fixed first-phase blocks and excludes the other ten', () => {
  const active = MANIFEST.blocks
    .filter((block) => block.scopeActivation === SCOPE_ACTIVATION.IN_SCOPE)
    .map((block) => block.id);
  const excluded = MANIFEST.blocks
    .filter((block) => block.scopeActivation === SCOPE_ACTIVATION.EXCLUDED_BY_SCOPE)
    .map((block) => block.id);

  assert.deepEqual([...active].sort(), [...ACTIVE_BLOCK_IDS].sort());
  assert.deepEqual([...excluded].sort(), [...EXCLUDED_BLOCK_IDS].sort());
  for (const block of MANIFEST.blocks) {
    if (ACTIVE_BLOCK_IDS.includes(block.id)) {
      assert.deepEqual(block.slicePolicy, { kind: SLICE_POLICY.UNSEGMENTED });
      assert.equal(Object.hasOwn(block.slicePolicy, 'slices'), false);
    } else {
      assert.equal(Object.hasOwn(block, 'slicePolicy'), false);
    }
  }
  assert.deepEqual(Object.values(SLICE_POLICY), ['UNSEGMENTED', 'FIXED', 'DISCOVERY']);
  assert.deepEqual(Object.values(SLICE_DISCOVERY_COMPLETENESS), [
    'COMPLETE',
    'INCOMPLETE',
    'UNKNOWN',
  ]);
});

test('blocks have no SQL or request path and all execution capability is disabled', () => {
  const forbiddenKeys = new Set([
    'sql',
    'query',
    'sqlText',
    'queryText',
    'request',
    'requestBody',
    'executor',
    'execute',
  ]);

  assert.equal(MANIFEST.executionEnabled, false);
  for (const block of MANIFEST.blocks) {
    assert.equal(block.executionCapability, EXECUTION_CAPABILITY.NONE);
    assert.equal(block.executionAllowed, false);
    for (const key of collectObjectKeys(block)) {
      assert.equal(forbiddenKeys.has(key), false, `${block.id} contains forbidden field ${key}`);
    }
  }
});

test('every block documents scope, dependencies, outputs, conclusions and limits', () => {
  for (const block of MANIFEST.blocks) {
    assert.ok(block.objective.length > 0, `${block.id} objective`);
    assert.ok(block.functionalScope.description.length > 0, `${block.id} scope`);
    assert.ok(Array.isArray(block.dependencies), `${block.id} dependencies`);
    assert.ok(block.expectedOutput.fields.length > 0, `${block.id} expected output`);
    assert.ok(block.conclusionsAllowed.length > 0, `${block.id} allowed conclusions`);
    assert.ok(block.conclusionsForbidden.length > 0, `${block.id} forbidden conclusions`);
    assert.ok(block.knownLimitations.length > 0, `${block.id} limitations`);
  }
});

test('R06 exposes the nullable requester-profile contract and its own revision', () => {
  const durableQueue = MANIFEST.knownObjects.find(
    (object) => object.id === 'durable_r2_queue',
  );
  const r06 = MANIFEST.blocks.find((block) => block.id === 'R06');

  assert.ok(durableQueue.expectedFacts.includes('requested_by_profile_id integer nullable'));
  assert.deepEqual(r06.expectedOutput.fields, [
    'total_request_count',
    'null_auth_requester_invariant_count',
    'null_requested_by_profile_id_count',
    'auth_requester_exists_count',
    'auth_requester_missing_count',
    'profile_exists_count',
    'profile_row_absent_count',
    'auth_exists_without_profile_id_count',
    'profile_link_null_count',
    'profile_auth_link_matches_count',
    'profile_auth_link_inconsistent_count',
  ]);
  assert.equal(r06.blockVersion, '2.0.0');
  assert.equal(r06.definitionRevision, 2);
});

test('dependency graph is acyclic and S11 explicitly depends on S01', () => {
  assertAcyclic(MANIFEST.blocks);
  const s11 = MANIFEST.blocks.find((block) => block.id === 'S11');

  assert.deepEqual(s11.dependencies, ['S01']);
});

test('execution statuses and business results are separate contracts', () => {
  const executionStatuses = Object.values(EXECUTION_STATUS);
  const businessResults = Object.values(BUSINESS_RESULT);

  assert.deepEqual(executionStatuses, [
    'SUCCESS_COMPLETE',
    'SUCCESS_LIMITED',
    'INCOMPLETE',
    'BLOCKED',
    'ERROR',
    'AMBIGUOUS',
    'EXCLUDED_BY_SCOPE',
  ]);
  assert.deepEqual(businessResults, [
    'PASS',
    'FAIL',
    'INDETERMINATE',
    'NOT_APPLICABLE',
  ]);
  assert.equal(executionStatuses.some((status) => businessResults.includes(status)), false);
  assert.equal(
    MANIFEST.blocks.find((block) => block.id === 'G01').businessResultKind,
    'CHECK',
  );
  assert.equal(
    MANIFEST.blocks.find((block) => block.id === 'R01').businessResultKind,
    'INFORMATIONAL',
  );
  for (const block of MANIFEST.blocks) {
    assert.deepEqual(
      [block.blockVersion, block.definitionRevision],
      EXPECTED_BLOCK_VERSIONS[block.id],
      `${block.id} block version and revision`,
    );
  }
});

test('known objects are local expectations, never production confirmations', () => {
  assert.equal(MANIFEST.productionVerified, false);
  assert.equal(MANIFEST.localExpectationBasis.productionConfirmed, false);

  for (const object of MANIFEST.knownObjects) {
    assert.equal(object.productionConfirmed, false, object.id || object.qualifiedName);
    assert.match(object.classification, /LOCAL_DESIGN_AND_MIGRATION_EXPECTATION/);
    assert.ok(object.evidence.length > 0);
  }

  const imageReferences = MANIFEST.knownObjects.find((object) => object.id === 'image_references');
  assert.equal(imageReferences.columns.length, 6);
  assert.equal(imageReferences.designExpectedType, 'text');
  assert.equal(
    imageReferences.columns.filter((column) => column.typeBasis.includes('declared TEXT')).length,
    2,
  );
});

test('incomplete discovery provenance cannot be promoted to complete slice coverage', () => {
  const slice = createSliceDescriptor({
    blockId: 'S03',
    scopeKey: 'public.users',
    provenance: SLICE_PROVENANCE.DISCOVERY_INCOMPLETE,
  });

  assert.match(slice.sliceId, /^slice:v1:S03:[a-f0-9]{64}$/);
  assert.equal(slice.coverage, SLICE_COVERAGE.UNKNOWN);
  assert.equal(Object.isFrozen(slice), true);
  assert.throws(() => createSliceDescriptor({
    blockId: 'S03',
    scopeKey: 'public.users',
    provenance: SLICE_PROVENANCE.DISCOVERY_INCOMPLETE,
    coverage: 'COMPLETE',
  }), /unsupported fields/);
  assert.throws(() => readSliceDescriptor({
    ...slice,
    coverage: 'COMPLETE',
  }), /coverage conflicts/);
});

test('legacy slice descriptors remain readable without changing their identifiers', () => {
  const legacy = readSliceDescriptor({
    sliceId: 'S03:discovered:public.users',
    blockId: 'S03',
    scopeKey: 'public.users',
    provenance: SLICE_PROVENANCE.DISCOVERY_INCOMPLETE,
    coverage: SLICE_COVERAGE.UNKNOWN,
  });

  assert.equal(legacy.sliceId, 'S03:discovered:public.users');
  assert.equal(legacy.coverage, SLICE_COVERAGE.UNKNOWN);
});

test('manifest and all nested definitions are immutable', () => {
  assert.equal(isDeeplyFrozen(MANIFEST), true);
});
