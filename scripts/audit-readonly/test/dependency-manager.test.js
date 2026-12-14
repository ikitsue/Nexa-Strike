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
} = require('../contracts');
const { MANIFEST } = require('../manifest');
const { validateManifest, VALIDATION_STATE } = require('../manifest-validator');
const {
  createDependencyManager,
  DEPENDENCY_REASON,
  DEPENDENCY_STATE,
} = require('../dependency-manager');
const {
  createDependencyStateReader,
  createStateManager,
} = require('../state-manager');
const { createStateFixture, setSyntheticBlockState } = require('./helpers/state-manager-fixture');

function syntheticPass(overrides = {}) {
  return {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.PASS,
    observedCoverage: OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT,
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
    ...overrides,
  };
}

function syntheticFailure(executionStatus, overrides = {}) {
  return {
    executionStatus,
    ...(executionStatus === EXECUTION_STATUS.INCOMPLETE
      || executionStatus === EXECUTION_STATUS.AMBIGUOUS
      ? { businessResult: BUSINESS_RESULT.INDETERMINATE }
      : {}),
    ...(executionStatus === EXECUTION_STATUS.BLOCKED
      ? { blockingReasonCodes: [REASON_CODE.DEPENDENCY_NOT_SATISFIED] }
      : {}),
    ...(executionStatus === EXECUTION_STATUS.ERROR
      ? { errorCategory: ERROR_CATEGORY.RESPONSE_VALIDATION }
      : {}),
    ...overrides,
  };
}

test('only declared dependency edges are evaluated; informative inputs are not edges', () => {
  const fixture = createStateFixture();
  const s11 = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'S11');
  const g01 = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'G01');

  assert.deepEqual(s11.dependencies.map((entry) => entry.blockId), ['S01']);
  assert.equal(s11.dependencies[0].relation, 'DIRECT');
  assert.deepEqual(g01.dependencies.map((entry) => entry.blockId), ['S01']);
  assert.equal(g01.dependencies.some((entry) => ['S04', 'S05'].includes(entry.blockId)), false);
  assert.equal(s11.released, false);
  assert.ok(s11.reasonCodes.includes(DEPENDENCY_REASON.PLANNING_NOT_AUTHORIZED));
});

test('failure, incomplete, blocked, error, ambiguous, and not-applicable states never satisfy a dependency', () => {
  const outcomes = [
    {
      label: 'business FAIL',
      outcome: {
        executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
        businessResult: BUSINESS_RESULT.FAIL,
      },
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_BUSINESS_RESULT_NOT_PASS,
    },
    {
      label: 'INCOMPLETE',
      outcome: syntheticFailure(EXECUTION_STATUS.INCOMPLETE),
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL,
    },
    {
      label: 'BLOCKED',
      outcome: syntheticFailure(EXECUTION_STATUS.BLOCKED),
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL,
    },
    {
      label: 'ERROR',
      outcome: syntheticFailure(EXECUTION_STATUS.ERROR),
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL,
    },
    {
      label: 'AMBIGUOUS',
      outcome: syntheticFailure(EXECUTION_STATUS.AMBIGUOUS),
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL,
    },
    {
      label: 'NOT_APPLICABLE',
      outcome: {
        executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
        businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
        notApplicableReason: NOT_APPLICABLE_REASON.CONTROL_NOT_RELEVANT,
      },
      expectedReason: DEPENDENCY_REASON.DEPENDENCY_BUSINESS_RESULT_NOT_PASS,
    },
  ];

  for (const { label, outcome, expectedReason } of outcomes) {
    const fixture = createStateFixture();
    setSyntheticBlockState(fixture.run, 'S01', outcome);
    const result = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'S11');

    assert.equal(result.state, DEPENDENCY_STATE.BLOCKED, label);
    assert.equal(result.released, false, label);
    assert.ok(result.dependencies[0].reasonCodes.includes(expectedReason), label);
  }
});

test('excluded blocks remain distinct and cannot be treated as dependencies or absence', () => {
  const fixture = createStateFixture();
  const excluded = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'S02');

  assert.equal(excluded.state, DEPENDENCY_STATE.EXCLUDED_BY_SCOPE);
  assert.equal(excluded.released, false);
  assert.ok(excluded.reasonCodes.includes(DEPENDENCY_REASON.TARGET_BLOCK_EXCLUDED));
  assert.ok(excluded.reasonCodes.includes(DEPENDENCY_REASON.PLANNING_NOT_AUTHORIZED));
});

test('reported delivery and incomplete coverage do not establish dependency trust', () => {
  const fixture = createStateFixture();
  setSyntheticBlockState(fixture.run, 'S01', syntheticPass({
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
    observedCoverage: OBSERVED_COVERAGE.PARTIAL,
  }));
  const partial = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'S11');
  const dependency = partial.dependencies[0];

  assert.ok(dependency.reasonCodes.includes(
    DEPENDENCY_REASON.DEPENDENCY_OBSERVED_COVERAGE_INCOMPLETE,
  ));
  assert.ok(dependency.reasonCodes.includes(DEPENDENCY_REASON.DEPENDENCY_TRUST_UNVERIFIED));
  assert.equal(partial.released, false);

  const missingGuarantee = createStateFixture();
  setSyntheticBlockState(missingGuarantee.run, 'S01', syntheticPass({
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.UNKNOWN,
    observedCoverage: OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT,
  }));
  const result = missingGuarantee.dependencyManager.evaluateBlock(
    missingGuarantee.run.runId,
    'S11',
  );
  assert.ok(result.dependencies[0].reasonCodes.includes(
    DEPENDENCY_REASON.DEPENDENCY_DELIVERY_NOT_REPORTED_COMPLETE,
  ));
  assert.equal(result.released, false);
});

test('failed direct and transitive dependencies block descendants', () => {
  const failureCases = [
    syntheticFailure(EXECUTION_STATUS.INCOMPLETE),
    syntheticFailure(EXECUTION_STATUS.AMBIGUOUS),
    syntheticFailure(EXECUTION_STATUS.ERROR),
    syntheticFailure(EXECUTION_STATUS.BLOCKED),
    {
      executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
      businessResult: BUSINESS_RESULT.FAIL,
    },
  ];

  for (const failure of failureCases) {
    const fixture = createStateFixture();
    setSyntheticBlockState(fixture.run, 'S01', failure);
    setSyntheticBlockState(fixture.run, 'G01', syntheticPass());
    const result = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'R01');
    const direct = result.dependencies.find((entry) => entry.blockId === 'G01');
    const transitive = result.dependencies.find((entry) => entry.blockId === 'S01');

    assert.equal(direct.relation, 'DIRECT');
    assert.equal(transitive.relation, 'TRANSITIVE');
    assert.ok(transitive.reasonCodes.length > 0);
    assert.equal(result.state, DEPENDENCY_STATE.BLOCKED);
    assert.equal(result.released, false);
  }
});

test('closed runs and integrity violations remain blocking regardless of local dependency states', () => {
  const closed = createStateFixture({ status: RUN_STATUS.CLOSED });
  const closedResult = closed.dependencyManager.evaluateBlock(closed.run.runId, 'S11');
  assert.equal(closedResult.runLifecycleStatus, LIFECYCLE_STATUS.FINALIZED);
  assert.deepEqual(closedResult.integrityViolations, []);
  assert.ok(closedResult.reasonCodes.includes(DEPENDENCY_REASON.RUN_FINALIZED));
  assert.equal(closedResult.released, false);

  const corrupt = createStateFixture({
    status: RUN_STATUS.CLOSED,
    blockOverrides: {
      S02: {
        lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
        startedAt: '2026-11-25T09:00:01.000Z',
      },
    },
  });
  setSyntheticBlockState(corrupt.run, 'S01', syntheticPass());
  setSyntheticBlockState(corrupt.run, 'G01', syntheticPass());
  const corruptResult = corrupt.dependencyManager.evaluateBlock(corrupt.run.runId, 'R01');
  assert.ok(corruptResult.integrityViolations.length > 0);
  assert.ok(corruptResult.reasonCodes.includes(DEPENDENCY_REASON.RUN_INTEGRITY_VIOLATIONS));
  assert.equal(corruptResult.state, DEPENDENCY_STATE.BLOCKED);
  assert.equal(corruptResult.released, false);
});

test('an unrelated failure does not alter a separate dependency branch', () => {
  const fixture = createStateFixture();
  setSyntheticBlockState(fixture.run, 'S01', syntheticPass());
  setSyntheticBlockState(fixture.run, 'G01', {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.FAIL,
  });
  setSyntheticBlockState(fixture.run, 'G02', syntheticPass());

  const result = fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'A01');
  const dependencyIds = result.dependencies.map((entry) => entry.blockId);
  assert.ok(dependencyIds.includes('G02'));
  assert.ok(dependencyIds.includes('S01'));
  assert.equal(dependencyIds.includes('G01'), false);
  assert.equal(result.state, DEPENDENCY_STATE.INDETERMINATE);
  assert.equal(result.released, false);
});

test('dependency managers require a branded read-only state reader', () => {
  assert.throws(
    () => createDependencyManager({ stateManager: {} }),
    (error) => error.code === 'STATE_MANAGER_NOT_VALIDATED',
  );
  const fixture = createStateFixture();
  assert.deepEqual(Reflect.ownKeys(fixture.dependencyStateReader), [
    'getBlockDefinitions',
    'getDependencyRunSnapshot',
    'getRunIntegrityViolations',
    'getRunLifecycleStatus',
  ]);
  assert.equal(fixture.dependencyStateReader.closeRun, undefined);
  assert.equal(fixture.dependencyStateReader.recordBlockOutcome, undefined);
  assert.equal(fixture.dependencyManager.evaluateBlock(fixture.run.runId, 'S01').released, false);
});

test('unknown dependencies and cycles are rejected before creating a state reader', () => {
  for (const mutation of [
    (manifest) => {
      manifest.blocks.find((block) => block.id === 'S11').dependencies = ['MISSING'];
    },
    (manifest) => {
      manifest.blocks.find((block) => block.id === 'S01').dependencies = ['S11'];
    },
  ]) {
    const candidate = JSON.parse(JSON.stringify(MANIFEST));
    mutation(candidate);
    const validation = validateManifest(candidate);

    assert.equal(validation.valid, false);
    assert.equal(validation.states.planning, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
    assert.throws(
      () => createStateManager({
        ledgerReader: createStateFixture().ledgerReader,
        manifestValidation: validation,
      }),
      (error) => error.code === 'MANIFEST_NOT_VALIDATED',
    );
  }
});
