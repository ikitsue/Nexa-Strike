'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { MANIFEST } = require('../manifest');
const ledgerApi = require('../ledger');
const { createAuditRuntime } = ledgerApi;
const {
  validateManifest,
  VALIDATION_STATE,
} = require('../manifest-validator');
const { ResponseValidator } = require('../response-validator');
const { EXECUTION_STATUS, LIFECYCLE_STATUS } = require('../contracts');

const CREATED_AT = '2026-11-25T09:00:00.000Z';
const RUNTIME_KEYS = [
  'runId',
  'getRunSnapshot',
  'exportRedacted',
  'evaluateBlock',
];

function createRuntime(overrides = {}) {
  return createAuditRuntime({
    manifestJson: JSON.stringify(MANIFEST),
    createdAt: CREATED_AT,
    ...overrides,
  });
}

function collectKeys(value, output = []) {
  if (!value || typeof value !== 'object') {
    return output;
  }
  for (const [key, child] of Object.entries(value)) {
    output.push(key);
    collectKeys(child, output);
  }
  return output;
}

test('ledger exports only the runtime factory', () => {
  assert.deepEqual(Reflect.ownKeys(ledgerApi), ['createAuditRuntime']);
  assert.equal(Object.isFrozen(ledgerApi), true);
});

test('runtime exposes only the frozen read-only facade on a null prototype', () => {
  const runtime = createRuntime();

  assert.deepEqual(Reflect.ownKeys(runtime), RUNTIME_KEYS);
  assert.equal(Object.getPrototypeOf(runtime), null);
  assert.equal(Object.isFrozen(runtime), true);
  for (const mutator of [
    'createRun',
    'addSlice',
    'startBlock',
    'startSlice',
    'recordBlockOutcome',
    'recordSliceOutcome',
    'closeRun',
    'getRun',
    'ledger',
    'stateManager',
    'responseValidators',
    'dependencyManager',
    'manifestValidation',
    'manifestValidator',
    'manifestIdentity',
    'manifestDigest',
  ]) {
    assert.equal(mutator in runtime, false, `${mutator} must not be exposed`);
  }
});

test('public snapshots are redacted and omit runtime state and authority fields', () => {
  const runtime = createRuntime();
  const snapshot = runtime.getRunSnapshot();
  const forbiddenKeys = new Set([
    'scopeKey',
    'scopeActivation',
    'manifestSnapshot',
    'manifestValidation',
    'capability',
    'capabilities',
    'proof',
    'proofs',
    'proofId',
  ]);

  assert.equal(snapshot.runId, runtime.runId);
  assert.equal(snapshot.status, 'OPEN');
  assert.deepEqual(collectKeys(snapshot).filter((key) => forbiddenKeys.has(key)), []);
  assert.equal(snapshot.blocks.find((block) => block.blockId === 'S01').lifecycleStatus,
    LIFECYCLE_STATUS.PLANNED);
});

test('snapshots are independent redacted copies and cannot mutate runtime state', () => {
  const runtime = createRuntime();
  const first = runtime.getRunSnapshot();
  const second = runtime.exportRedacted();
  const expectedDependencies = [...first.blocks[0].dependencies];

  assert.notStrictEqual(first, second);
  assert.notStrictEqual(first.blocks, second.blocks);
  assert.notStrictEqual(first.blocks[0], second.blocks[0]);
  assert.equal(Object.isFrozen(first.blocks[0].dependencies), true);
  assert.throws(() => first.blocks[0].dependencies.push('S01'), TypeError);
  assert.deepEqual(runtime.getRunSnapshot().blocks[0].dependencies, expectedDependencies);
});

test('runtime is inert, denies starts, and never releases dependencies', () => {
  const runtime = createRuntime();
  const snapshotBefore = runtime.getRunSnapshot();
  const evaluation = runtime.evaluateBlock('S11');

  assert.equal(runtime.startBlock, undefined);
  assert.equal(runtime.startSlice, undefined);
  assert.equal(snapshotBefore.status, 'OPEN');
  assert.equal(snapshotBefore.blocks.find((block) => block.blockId === 'S01').startedAt, null);
  assert.equal(evaluation.released, false);
  assert.ok(evaluation.reasonCodes.includes(VALIDATION_STATE.PLANNING_NOT_AUTHORIZED));
  assert.equal(
    evaluation.dependencies.find((dependency) => dependency.blockId === 'S01').lifecycleStatus,
    LIFECYCLE_STATUS.PLANNED,
  );
  assert.deepEqual(runtime.getRunSnapshot(), snapshotBefore);
});

test('manifest and response-planning locks remain closed', () => {
  const validation = validateManifest(MANIFEST);
  const response = ResponseValidator({
    manifestValidation: validation,
    blockId: 'S01',
  }).validate();

  assert.equal(validation.states.responseContract, VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED);
  assert.equal(validation.states.planning, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
  assert.equal(validation.planAuthorized, false);
  assert.equal(response.responseContractState, VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED);
  assert.equal(response.planningAuthorized, false);
  assert.equal([
    EXECUTION_STATUS.SUCCESS_COMPLETE,
    EXECUTION_STATUS.SUCCESS_LIMITED,
  ].includes(response.executionStatus), false);
  assert.ok(response.reasonCodes.includes(VALIDATION_STATE.PLANNING_NOT_AUTHORIZED));
  assert.ok(response.reasonCodes.includes('RESPONSE_CONTRACT_UNDEFINED'));
});

test('facade has no route to record or fabricate a positive result', () => {
  const runtime = createRuntime();
  const snapshotBefore = runtime.getRunSnapshot();
  const positiveStatuses = [
    EXECUTION_STATUS.SUCCESS_COMPLETE,
    EXECUTION_STATUS.SUCCESS_LIMITED,
  ];

  assert.equal(runtime.recordBlockOutcome, undefined);
  assert.equal(runtime.recordSliceOutcome, undefined);
  assert.equal(runtime.addSlice, undefined);
  assert.equal(snapshotBefore.blocks.some((block) => (
    positiveStatuses.includes(block.executionStatus)
  )), false);
  assert.deepEqual(runtime.getRunSnapshot(), snapshotBefore);
});

test('manifest input must be strict JSON text without duplicate keys', () => {
  assert.throws(
    () => createAuditRuntime({ manifestJson: MANIFEST }),
    /manifestJson must be JSON text/,
  );
  assert.throws(
    () => createAuditRuntime({
      manifestJson: '{"version":"1.1.0","\\u0076ersion":"1.1.0","blocks":[]}',
    }),
    /duplicate object keys/,
  );
  assert.throws(
    () => createAuditRuntime({
      manifestJson: '{"version":"1.1.0","unknown":{"key":1,"\\u006bey":2}}',
    }),
    /duplicate object keys/,
  );
  assert.throws(
    () => createAuditRuntime({ manifestJson: '{invalid' }),
    SyntaxError,
  );
});

test('runtime input rejects extra fields and non-canonical creation times', () => {
  assert.throws(
    () => createRuntime({ proof: {} }),
    /unsupported fields/,
  );
  assert.throws(
    () => createRuntime({ createdAt: '2026-11-25T09:00:00Z' }),
    /canonical UTC ISO timestamp/,
  );
  const validation = validateManifest(MANIFEST);
  for (const suppliedValidation of [
    validation,
    JSON.parse(JSON.stringify(validation)),
  ]) {
    assert.throws(
      () => createRuntime({ manifestValidation: suppliedValidation }),
      /unsupported fields/,
    );
  }
  assert.throws(
    () => createAuditRuntime(new Proxy({}, {
      getPrototypeOf() {
        throw new Error('proxy trap must not run');
      },
    })),
    /plain object/,
  );
});

test('runtime cannot be constructed with an external ledger reader', () => {
  let readerCalled = false;
  const externalReader = {
    getRun() {
      readerCalled = true;
      throw new Error('external reader must not be used');
    },
  };

  assert.throws(
    () => createRuntime({ ledgerReader: externalReader }),
    /unsupported fields/,
  );
  assert.equal(readerCalled, false);
});
