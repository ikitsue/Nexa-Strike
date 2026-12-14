'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  API_DELIVERY_GUARANTEE,
  BUSINESS_RESULT,
  ERROR_CATEGORY,
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  NOT_APPLICABLE_REASON,
  OBSERVED_COVERAGE,
  REASON_CODE,
  RUN_STATUS,
  SLICE_POLICY,
  TEMPORAL_CONSISTENCY,
} = require('../contracts');
const {
  createClosedRunCandidate,
  isSliceDeclared,
  validateOutcomeForEntity,
} = require('../ledger-invariants');
const { MANIFEST } = require('../manifest');

const CREATED_AT = '2026-11-25T09:00:00.000Z';
const STARTED_AT = '2026-11-25T09:00:01.000Z';
const FINISHED_AT = '2026-11-25T09:00:02.000Z';

function entity(overrides = {}) {
  return {
    lifecycleStatus: LIFECYCLE_STATUS.PLANNED,
    createdAt: CREATED_AT,
    startedAt: null,
    ...overrides,
  };
}

test('invalid close timestamps leave the source run deeply unchanged', () => {
  const run = {
    runId: 'fixture-run',
    status: RUN_STATUS.OPEN,
    closedAt: null,
    metadata: { revision: 3 },
    blocks: new Map([['S01', { lifecycleStatus: LIFECYCLE_STATUS.PLANNED }]]),
  };
  const before = {
    ...run,
    metadata: { ...run.metadata },
    blocks: new Map([...run.blocks].map(([key, value]) => [key, { ...value }])),
  };

  assert.throws(() => createClosedRunCandidate(run, 'not-a-timestamp'), TypeError);
  assert.deepEqual(run, before);
});

test('closed run candidates are prepared without mutating the source run', () => {
  const run = {
    runId: 'fixture-run',
    status: RUN_STATUS.OPEN,
    closedAt: null,
    blocks: new Map([['S01', { lifecycleStatus: LIFECYCLE_STATUS.PLANNED }]]),
  };

  const candidate = createClosedRunCandidate(run, FINISHED_AT);

  assert.equal(candidate.status, RUN_STATUS.CLOSED);
  assert.equal(candidate.closedAt, FINISHED_AT);
  assert.equal(run.status, RUN_STATUS.OPEN);
  assert.equal(run.closedAt, null);
});

test('active unsegmented manifest blocks declare no slices', () => {
  const candidateSlice = {
    sliceId: 'untrusted-slice',
    identityVersion: 'nexa-slice-identity:v2',
    blockId: 'S01',
    scopeKey: 'untrusted-scope',
    provenance: 'MANIFEST_FIXED',
    coverage: 'DECLARED',
  };
  const activeBlocks = MANIFEST.blocks.filter(
    (block) => block.scopeActivation !== 'EXCLUDED_BY_SCOPE',
  );

  assert.equal(activeBlocks.length, 12);
  for (const block of activeBlocks) {
    assert.equal(block.slicePolicy.kind, SLICE_POLICY.UNSEGMENTED, block.id);
    assert.equal(isSliceDeclared(block, { ...candidateSlice, blockId: block.id }), false);
  }
});

test('outcome rules reject incoherent status, reason, and lifecycle combinations', () => {
  const planned = entity();
  const invalidOutcomes = [
    { executionStatus: EXECUTION_STATUS.BLOCKED },
    {
      executionStatus: EXECUTION_STATUS.ERROR,
      businessResult: BUSINESS_RESULT.FAIL,
      errorCategory: ERROR_CATEGORY.CLIENT,
      finishedAt: FINISHED_AT,
    },
    {
      executionStatus: EXECUTION_STATUS.INCOMPLETE,
      businessResult: BUSINESS_RESULT.PASS,
      finishedAt: FINISHED_AT,
    },
    {
      executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
      businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
      finishedAt: FINISHED_AT,
    },
    {
      executionStatus: EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
      businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
      notApplicableReason: NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE,
      finishedAt: FINISHED_AT,
    },
    {
      executionStatus: EXECUTION_STATUS.BLOCKED,
      blockingReasonCodes: [REASON_CODE.DEPENDENCY_NOT_SATISFIED],
      unexpected: 'field',
      finishedAt: FINISHED_AT,
    },
  ];

  for (const outcome of invalidOutcomes) {
    assert.throws(() => validateOutcomeForEntity(planned, outcome, 'block'));
  }
  assert.throws(() => validateOutcomeForEntity(
    entity({ lifecycleStatus: LIFECYCLE_STATUS.FINALIZED }),
    {
      executionStatus: EXECUTION_STATUS.BLOCKED,
      blockingReasonCodes: [REASON_CODE.DEPENDENCY_NOT_SATISFIED],
      finishedAt: FINISHED_AT,
    },
    'block',
  ), /already finalized/);
  assert.throws(() => validateOutcomeForEntity(planned, {
    executionStatus: EXECUTION_STATUS.SUCCESS_LIMITED,
    businessResult: BUSINESS_RESULT.PASS,
    finishedAt: FINISHED_AT,
  }, 'block'), /must be RUNNING/);
});

test('planned entities may only receive explicitly classified BLOCKED or ERROR outcomes', () => {
  const blocked = validateOutcomeForEntity(entity(), {
    executionStatus: EXECUTION_STATUS.BLOCKED,
    blockingReasonCodes: [REASON_CODE.DEPENDENCY_NOT_SATISFIED],
    finishedAt: FINISHED_AT,
  }, 'block');
  const errored = validateOutcomeForEntity(entity(), {
    executionStatus: EXECUTION_STATUS.ERROR,
    errorCategory: ERROR_CATEGORY.RESPONSE_PARSE,
    finishedAt: FINISHED_AT,
  }, 'slice');

  assert.equal(blocked.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.deepEqual(blocked.blockingReasonCodes, [REASON_CODE.DEPENDENCY_NOT_SATISFIED]);
  assert.equal(errored.executionStatus, EXECUTION_STATUS.ERROR);
  assert.equal(errored.errorCategory, ERROR_CATEGORY.RESPONSE_PARSE);
});

test('execution, coverage, delivery, and temporal fields remain independent', () => {
  const outcome = validateOutcomeForEntity(entity({
    lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
    startedAt: STARTED_AT,
  }), {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.FAIL,
    observedCoverage: OBSERVED_COVERAGE.PARTIAL,
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
    temporalConsistency: TEMPORAL_CONSISTENCY.INCONSISTENCY_OBSERVED,
    observations: [{ code: 'ROW_COUNT', value: 4 }],
    finishedAt: FINISHED_AT,
  }, 'block');

  assert.equal(outcome.executionStatus, EXECUTION_STATUS.SUCCESS_COMPLETE);
  assert.equal(outcome.businessResult, BUSINESS_RESULT.FAIL);
  assert.equal(outcome.observedCoverage, OBSERVED_COVERAGE.PARTIAL);
  assert.equal(
    outcome.apiDeliveryGuarantee,
    API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
  );
  assert.equal(
    outcome.temporalConsistency,
    TEMPORAL_CONSISTENCY.INCONSISTENCY_OBSERVED,
  );
  assert.deepEqual(outcome.observations, [{ code: 'ROW_COUNT', value: 4 }]);
});

test('outcomes preserve per-entity timestamp ordering and validate observations', () => {
  const running = entity({
    lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
    startedAt: STARTED_AT,
  });
  const baseOutcome = {
    executionStatus: EXECUTION_STATUS.ERROR,
    errorCategory: ERROR_CATEGORY.RESPONSE_PARSE,
    finishedAt: FINISHED_AT,
  };

  assert.throws(() => validateOutcomeForEntity(running, {
    ...baseOutcome,
    finishedAt: CREATED_AT,
  }, 'slice'), /cannot precede startedAt/);
  assert.throws(() => validateOutcomeForEntity(entity(), {
    ...baseOutcome,
    finishedAt: '2026-11-25T08:59:59.000Z',
  }, 'block'), /cannot precede createdAt/);
  assert.throws(() => validateOutcomeForEntity(running, {
    ...baseOutcome,
    observations: [{ code: 'RAW_RESPONSE', value: 'unredacted' }],
  }, 'slice'), /finite numbers or booleans/);
});

test('NOT_APPLICABLE and exclusion outcomes require matching coded reasons', () => {
  assert.throws(() => validateOutcomeForEntity(entity(), {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
    finishedAt: FINISHED_AT,
  }, 'block'), /explicit coded reason/);

  const applicable = validateOutcomeForEntity(entity({
    lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
    startedAt: STARTED_AT,
  }), {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
    notApplicableReason: NOT_APPLICABLE_REASON.CONTROL_NOT_RELEVANT,
    finishedAt: FINISHED_AT,
  }, 'block');
  assert.equal(applicable.businessResult, BUSINESS_RESULT.NOT_APPLICABLE);
  assert.equal(applicable.notApplicableReason, NOT_APPLICABLE_REASON.CONTROL_NOT_RELEVANT);

});
