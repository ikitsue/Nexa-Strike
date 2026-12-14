'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { buildRedactedExport } = require('../ledger-export');
const { TEMPORAL_CONSISTENCY } = require('../contracts');

function makeSlice(sliceId, finishedAt) {
  return {
    sliceId,
    identityVersion: null,
    blockId: 'S01',
    scopeKey: 'private-scope-value',
    provenance: 'MANIFEST_FIXED',
    logicalCoverage: 'DECLARED',
    observedCoverage: 'NOT_OBSERVED',
    apiDeliveryGuarantee: 'UNKNOWN',
    temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
    fingerprint: null,
    lifecycleStatus: 'PLANNED',
    executionStatus: null,
    businessResult: null,
    notApplicableReason: null,
    blockingReasonCodes: [],
    limitationCodes: [],
    inconsistencyCodes: [],
    errorCategory: null,
    observations: [],
    resultAbsenceReason: 'NOT_STARTED',
    createdAt: '2026-11-25T09:00:00.000Z',
    startedAt: null,
    finishedAt,
    rawResponse: 'private response text',
    rawError: 'private error text',
  };
}

function makeRun(slices, overrides = {}) {
  const block = {
    blockId: 'S01',
    blockVersion: '1.0.0',
    definitionRevision: 1,
    dependencies: ['S00'],
    fingerprint: null,
    lifecycleStatus: 'PLANNED',
    executionStatus: null,
    businessResult: null,
    notApplicableReason: null,
    logicalCoverage: 'DECLARED',
    observedCoverage: 'NOT_OBSERVED',
    apiDeliveryGuarantee: 'UNKNOWN',
    temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
    blockingReasonCodes: [],
    limitationCodes: [],
    inconsistencyCodes: [],
    errorCategory: null,
    observations: [{ code: 'ROW_COUNT', value: 4 }],
    resultAbsenceReason: 'NOT_STARTED',
    createdAt: '2026-11-25T09:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    slices: new Map(slices.map((slice) => [slice.sliceId, slice])),
    scopeKey: 'private-scope-value',
    rawResponse: 'private response text',
    rawError: 'private error text',
    url: 'https://private.example.invalid/path',
    uuid: '123e4567-e89b-12d3-a456-426614174000',
  };
  return {
    runId: 'fixture-run',
    manifestVersion: '1.0.0',
    manifestClassification: 'LEGACY_READ_ONLY',
    manifestSnapshot: { private: 'manifest data' },
    status: 'OPEN',
    temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
    snapshot: null,
    createdAt: '2026-11-25T09:00:00.000Z',
    closedAt: null,
    blocks: new Map([['S01', Object.assign(block, overrides)]]),
  };
}

test('redacted export omits raw scopes, responses, URLs, identifiers, and arbitrary errors', () => {
  const run = makeRun([
    makeSlice('legacy-user@example.invalid', '2026-11-25T09:00:02.000Z'),
  ]);
  const exported = buildRedactedExport(run);
  const serialized = JSON.stringify(exported);

  for (const sensitiveValue of [
    'private-scope-value',
    'private response text',
    'private error text',
    'https://private.example.invalid/path',
    '123e4567-e89b-12d3-a456-426614174000',
    'scopeKey',
    'rawResponse',
    'rawError',
    'manifestSnapshot',
  ]) {
    assert.equal(serialized.includes(sensitiveValue), false, sensitiveValue);
  }
  assert.equal(exported.manifestClassification, 'LEGACY_READ_ONLY');
  assert.equal(exported.blocks[0].slices[0].sliceId, 'LEGACY_ID_REDACTED');
  assert.equal(exported.snapshot, null);
});

test('export copies freeze-safe fields and retains separate slice timestamps', () => {
  const firstSlice = makeSlice('legacy:first', '2026-11-25T09:00:02.000Z');
  const secondSlice = makeSlice('legacy:second', '2026-11-25T09:00:03.000Z');
  const run = makeRun([firstSlice, secondSlice]);
  const exported = buildRedactedExport(run);
  const slices = exported.blocks[0].slices;

  assert.equal(Object.isFrozen(exported), true);
  assert.equal(Object.isFrozen(exported.blocks[0].dependencies), true);
  assert.notStrictEqual(slices[0], firstSlice);
  assert.notStrictEqual(exported.blocks[0].observations, run.blocks.get('S01').observations);
  assert.equal(slices[0].finishedAt, '2026-11-25T09:00:02.000Z');
  assert.equal(slices[1].finishedAt, '2026-11-25T09:00:03.000Z');
  assert.equal(
    exported.temporalConsistency,
    TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
  );
  assert.throws(() => exported.blocks[0].dependencies.push('S99'), TypeError);
  assert.deepEqual(run.blocks.get('S01').dependencies, ['S00']);
});
