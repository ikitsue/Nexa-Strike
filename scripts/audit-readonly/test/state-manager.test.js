'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  BUSINESS_RESULT,
  ERROR_CATEGORY,
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  REASON_CODE,
  RUN_STATUS,
} = require('../contracts');
const { MANIFEST } = require('../manifest');
const {
  createManifestValidator,
  validateManifest,
} = require('../manifest-validator');
const {
  createStateManager,
  evaluateLifecycleTransition,
  RUN_INTEGRITY_CODE,
  TRANSITION_CODE,
} = require('../state-manager');
const {
  CREATED_AT,
  createStateFixture,
  makeSyntheticSlice,
} = require('./helpers/state-manager-fixture');

function blockedOutcome(overrides = {}) {
  return {
    executionStatus: EXECUTION_STATUS.BLOCKED,
    blockingReasonCodes: [REASON_CODE.DEPENDENCY_NOT_SATISFIED],
    finishedAt: '2026-11-25T09:00:02.000Z',
    ...overrides,
  };
}

function copyState(value) {
  if (Array.isArray(value)) {
    return value.map(copyState);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const copy = Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value)) {
    copy[key] = copyState(value[key]);
  }
  return copy;
}

test('transition matrix rejects unauthorized starts and terminal changes', () => {
  const deniedStart = evaluateLifecycleTransition({
    currentStatus: LIFECYCLE_STATUS.PLANNED,
    nextStatus: LIFECYCLE_STATUS.RUNNING,
  });
  const blockedFinalization = evaluateLifecycleTransition({
    currentStatus: LIFECYCLE_STATUS.PLANNED,
    nextStatus: LIFECYCLE_STATUS.FINALIZED,
    executionStatus: EXECUTION_STATUS.BLOCKED,
  });
  const positiveFinalization = evaluateLifecycleTransition({
    currentStatus: LIFECYCLE_STATUS.PLANNED,
    nextStatus: LIFECYCLE_STATUS.FINALIZED,
    executionStatus: EXECUTION_STATUS.SUCCESS_LIMITED,
  });
  const repeatedFinalization = evaluateLifecycleTransition({
    currentStatus: LIFECYCLE_STATUS.FINALIZED,
    nextStatus: LIFECYCLE_STATUS.FINALIZED,
    executionStatus: EXECUTION_STATUS.ERROR,
  });

  assert.equal(deniedStart.allowed, false);
  assert.equal(deniedStart.code, TRANSITION_CODE.PLANNING_NOT_AUTHORIZED);
  assert.equal(blockedFinalization.allowed, true);
  assert.equal(positiveFinalization.allowed, false);
  assert.equal(repeatedFinalization.code, TRANSITION_CODE.ENTITY_ALREADY_FINALIZED);
});

test('run lifecycle is derived from entity timestamps without a persisted lifecycle field', () => {
  const fixture = createStateFixture();

  assert.equal(
    fixture.stateManager.getRunLifecycleStatus(fixture.run.runId),
    LIFECYCLE_STATUS.PLANNED,
  );
  assert.deepEqual(fixture.stateManager.getRunIntegrityViolations(fixture.run.runId), []);
  assert.equal(Object.hasOwn(fixture.ledgerReader.getRun(fixture.run.runId), 'lifecycleStatus'), false);

  const block = fixture.run.blocks.find((entry) => entry.blockId === 'S01');
  block.lifecycleStatus = LIFECYCLE_STATUS.RUNNING;
  block.startedAt = '2026-11-25T09:00:01.000Z';
  assert.equal(
    fixture.stateManager.getRunLifecycleStatus(fixture.run.runId),
    LIFECYCLE_STATUS.RUNNING,
  );
});

test('closed runs diagnose running blocks and slices but allow planned entities', () => {
  const planned = createStateFixture({ status: RUN_STATUS.CLOSED });
  assert.equal(
    planned.stateManager.getRunLifecycleStatus(planned.run.runId),
    LIFECYCLE_STATUS.FINALIZED,
  );
  assert.deepEqual(planned.stateManager.getRunIntegrityViolations(planned.run.runId), []);

  const runningBlock = createStateFixture({
    status: RUN_STATUS.CLOSED,
    blockOverrides: {
      S01: {
        lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
        startedAt: '2026-11-25T09:00:01.000Z',
      },
    },
  });
  assert.ok(runningBlock.stateManager.getRunIntegrityViolations(runningBlock.run.runId)
    .some((violation) => violation.code === RUN_INTEGRITY_CODE.RUN_CLOSED_WITH_RUNNING_ENTITY));

  const runningSlice = makeSyntheticSlice({
    lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
    startedAt: '2026-11-25T09:00:01.000Z',
  });
  const sliceFixture = createStateFixture({
    status: RUN_STATUS.CLOSED,
    blockOverrides: { S01: { slices: [runningSlice] } },
  });
  assert.ok(sliceFixture.stateManager.getRunIntegrityViolations(sliceFixture.run.runId)
    .some((violation) => violation.code === RUN_INTEGRITY_CODE.RUN_CLOSED_WITH_RUNNING_ENTITY
      && violation.entityType === 'SLICE'));
});

test('invalid startedAt states are diagnosed rather than normalized', () => {
  const runningWithoutTime = createStateFixture({
    blockOverrides: { S01: { lifecycleStatus: LIFECYCLE_STATUS.RUNNING } },
  });
  assert.ok(runningWithoutTime.stateManager.getRunIntegrityViolations(
    runningWithoutTime.run.runId,
  ).some((violation) => violation.code === RUN_INTEGRITY_CODE.ENTITY_STARTED_AT_REQUIRED));

  const plannedWithTime = createStateFixture({
    blockOverrides: { S01: { startedAt: CREATED_AT } },
  });
  assert.ok(plannedWithTime.stateManager.getRunIntegrityViolations(
    plannedWithTime.run.runId,
  ).some((violation) => violation.code === RUN_INTEGRITY_CODE.PLANNED_ENTITY_HAS_STARTED_AT));

  const nonCanonical = createStateFixture({
    blockOverrides: {
      S01: {
        lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
        startedAt: '2026-11-25T09:00:01Z',
      },
    },
  });
  assert.ok(nonCanonical.stateManager.getRunIntegrityViolations(nonCanonical.run.runId)
    .some((violation) => violation.code === RUN_INTEGRITY_CODE.ENTITY_STARTED_AT_INVALID));
});

test('StateManager exposes evaluations but no write operations', () => {
  const fixture = createStateFixture({
    blockOverrides: { S01: { slices: [makeSyntheticSlice()] } },
  });

  for (const method of ['finalizeBlock', 'finalizeSlice', 'closeRun', 'recordBlockOutcome']) {
    assert.equal(Object.hasOwn(fixture.stateManager, method), false);
  }
  assert.equal(typeof fixture.stateManager.evaluateBlockFinalization, 'function');
  assert.equal(typeof fixture.stateManager.evaluateSliceFinalization, 'function');
  assert.equal(typeof fixture.stateManager.evaluateRunClosure, 'function');
  assert.equal(fixture.stateManager.requestStartBlock(fixture.run.runId, 'S01').allowed, false);
  assert.equal(fixture.stateManager.requestStartSlice(
    fixture.run.runId,
    'S01',
    'fixture-slice',
  ).allowed, false);
});

test('StateManager rejects write-port injection and never invokes supplied callbacks', () => {
  const fixture = createStateFixture();
  let callbackInvoked = false;
  assert.throws(() => createStateManager({
    ledgerReader: fixture.ledgerReader,
    transitionPort: {
      closeRun() {
        callbackInvoked = true;
      },
    },
    manifestValidation: fixture.manifestValidation,
  }), (error) => error.code === TRANSITION_CODE.WRITE_PORT_UNSUPPORTED);
  assert.equal(callbackInvoked, false);

  assert.equal(
    fixture.stateManager.requestStartBlock(fixture.run.runId, 'S01').allowed,
    false,
  );
});

test('StateManager snapshots are detached, deeply frozen copies', () => {
  const fixture = createStateFixture();
  const stateManager = createStateManager({
    ledgerReader: Object.freeze({
      getRun: () => fixture.run,
    }),
    manifestValidation: fixture.manifestValidation,
  });
  const snapshot = stateManager.getRunSnapshot(fixture.run.runId);
  const sourceBlock = fixture.run.blocks.find((block) => block.blockId === 'S01');
  const copiedBlock = snapshot.blocks.find((block) => block.blockId === 'S01');

  assert.notStrictEqual(snapshot, fixture.run);
  assert.notStrictEqual(snapshot.blocks, fixture.run.blocks);
  assert.notStrictEqual(copiedBlock, sourceBlock);
  assert.notStrictEqual(copiedBlock.dependencies, sourceBlock.dependencies);
  assert.notStrictEqual(snapshot.manifestSnapshot, fixture.run.manifestSnapshot);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(copiedBlock), true);
  assert.equal(Object.isFrozen(copiedBlock.dependencies), true);
  assert.throws(() => copiedBlock.dependencies.push('S01'), TypeError);
  assert.equal(sourceBlock.dependencies.includes('S01'), false);
});

test('StateManager rejects proxy snapshots without running proxy traps', () => {
  const fixture = createStateFixture();
  let trapInvoked = false;
  const proxyRun = new Proxy(fixture.run, {
    getPrototypeOf() {
      trapInvoked = true;
      throw new Error('snapshot proxy trap must not run');
    },
  });
  const stateManager = createStateManager({
    ledgerReader: Object.freeze({
      getRun: () => proxyRun,
    }),
    manifestValidation: fixture.manifestValidation,
  });

  assert.throws(
    () => stateManager.getRunSnapshot(fixture.run.runId),
    (error) => error.code === TRANSITION_CODE.RUN_MANIFEST_MISMATCH,
  );
  assert.equal(trapInvoked, false);
});

test('finalization decisions contain no run or ledger references', () => {
  const fixture = createStateFixture();
  const decision = fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    blockedOutcome(),
  );

  assert.deepEqual(Reflect.ownKeys(decision), [
    'allowed',
    'code',
    'reasonCodes',
    'currentStatus',
    'nextStatus',
  ]);
  assert.equal(Object.isFrozen(decision), true);
  assert.equal(Object.isFrozen(decision.reasonCodes), true);
  assert.equal(decision.run, undefined);
  assert.equal(decision.blocks, undefined);
  assert.equal(decision.manifestSnapshot, undefined);
  assert.equal(decision.ledger, undefined);
});

test('outcome accessors and proxies cannot run during evaluation', () => {
  const fixture = createStateFixture();
  const before = copyState(fixture.run);
  let getterInvoked = false;
  const accessorOutcome = {};
  Object.defineProperty(accessorOutcome, 'executionStatus', {
    enumerable: true,
    get() {
      getterInvoked = true;
      return EXECUTION_STATUS.BLOCKED;
    },
  });

  const accessorDecision = fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    accessorOutcome,
  );
  assert.equal(accessorDecision.code, TRANSITION_CODE.OUTCOME_INVALID);
  assert.equal(getterInvoked, false);

  let proxyTrapInvoked = false;
  const proxyOutcome = new Proxy(blockedOutcome(), {
    getPrototypeOf() {
      proxyTrapInvoked = true;
      throw new Error('outcome proxy trap must not run');
    },
  });
  const proxyDecision = fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    proxyOutcome,
  );
  assert.equal(proxyDecision.code, TRANSITION_CODE.OUTCOME_INVALID);
  assert.equal(proxyTrapInvoked, false);
  assert.deepEqual(fixture.run, before);
});

test('positive finalization remains refused and evaluation never changes the run', () => {
  const fixture = createStateFixture();
  const before = copyState(fixture.run);
  const decision = fixture.stateManager.evaluateBlockFinalization(fixture.run.runId, 'S01', {
    executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE,
    businessResult: BUSINESS_RESULT.PASS,
    finishedAt: '2026-11-25T09:00:02.000Z',
  });

  assert.equal(decision.allowed, false);
  assert.equal(decision.code, TRANSITION_CODE.TRANSITION_NOT_ALLOWED);
  assert.deepEqual(fixture.run, before);

  for (const executionStatus of [
    EXECUTION_STATUS.SUCCESS_COMPLETE,
    EXECUTION_STATUS.SUCCESS_LIMITED,
  ]) {
    const runningFixture = createStateFixture({
      blockOverrides: {
        S01: {
          lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
          startedAt: '2026-11-25T09:00:01.000Z',
        },
      },
    });
    const runningBefore = copyState(runningFixture.run);
    const runningDecision = runningFixture.stateManager.evaluateBlockFinalization(
      runningFixture.run.runId,
      'S01',
      {
        executionStatus,
        businessResult: BUSINESS_RESULT.PASS,
        finishedAt: '2026-11-25T09:00:02.000Z',
      },
    );

    assert.equal(runningDecision.allowed, false, executionStatus);
    assert.equal(
      runningDecision.code,
      TRANSITION_CODE.PLANNING_NOT_AUTHORIZED,
      executionStatus,
    );
    assert.deepEqual(runningFixture.run, runningBefore, executionStatus);
  }
});

test('planned blocks may be evaluated as blocked or error without changing state', () => {
  const fixture = createStateFixture();
  const before = copyState(fixture.run);
  const blocked = fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    blockedOutcome(),
  );
  assert.equal(blocked.allowed, true);
  assert.equal(blocked.code, TRANSITION_CODE.TRANSITION_ALLOWED);
  assert.deepEqual(fixture.run, before);
  assert.equal(fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    blockedOutcome(),
  ).allowed, true);

  const errorFixture = createStateFixture();
  const errorBefore = copyState(errorFixture.run);
  const errorDecision = errorFixture.stateManager.evaluateBlockFinalization(
    errorFixture.run.runId,
    'S01',
    {
      executionStatus: EXECUTION_STATUS.ERROR,
      errorCategory: ERROR_CATEGORY.CLIENT,
      finishedAt: '2026-11-25T09:00:02.000Z',
    },
  );
  assert.equal(errorDecision.allowed, true);
  assert.deepEqual(errorFixture.run, errorBefore);

  const runningFixture = createStateFixture({
    blockOverrides: {
      S01: {
        lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
        startedAt: '2026-11-25T09:00:01.000Z',
      },
    },
  });
  const runningBefore = copyState(runningFixture.run);
  const runningError = runningFixture.stateManager.evaluateBlockFinalization(
    runningFixture.run.runId,
    'S01',
    {
      executionStatus: EXECUTION_STATUS.ERROR,
      errorCategory: ERROR_CATEGORY.CLIENT,
      finishedAt: '2026-11-25T09:00:02.000Z',
    },
  );
  assert.equal(runningError.allowed, true);
  assert.deepEqual(runningFixture.run, runningBefore);
});

test('block and slice evaluations respect dependencies without changing state', () => {
  const fixture = createStateFixture({
    blockOverrides: { S01: { slices: [makeSyntheticSlice()] } },
  });
  const before = copyState(fixture.run);

  const prematureBlock = fixture.stateManager.evaluateBlockFinalization(
    fixture.run.runId,
    'S01',
    blockedOutcome(),
  );
  assert.equal(prematureBlock.code, TRANSITION_CODE.BLOCK_SLICES_NOT_FINALIZED);

  const sliceDecision = fixture.stateManager.evaluateSliceFinalization(
    fixture.run.runId,
    'S01',
    'fixture-slice',
    blockedOutcome(),
  );
  assert.equal(sliceDecision.allowed, true);
  assert.deepEqual(fixture.run, before);
});

test('invalid outcomes and run integrity violations are refused without mutation', () => {
  const invalidOutcome = createStateFixture();
  const invalidBefore = copyState(invalidOutcome.run);
  const invalid = invalidOutcome.stateManager.evaluateBlockFinalization(
    invalidOutcome.run.runId,
    'S01',
    { executionStatus: EXECUTION_STATUS.SUCCESS_COMPLETE, finishedAt: CREATED_AT },
  );
  assert.equal(invalid.code, TRANSITION_CODE.OUTCOME_INVALID);
  assert.deepEqual(invalidOutcome.run, invalidBefore);

  const corrupt = createStateFixture({
    blockOverrides: { S01: { startedAt: CREATED_AT } },
  });
  const corruptBefore = copyState(corrupt.run);
  const denied = corrupt.stateManager.evaluateBlockFinalization(
    corrupt.run.runId,
    'S01',
    blockedOutcome(),
  );
  assert.equal(denied.code, TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS);
  assert.deepEqual(corrupt.run, corruptBefore);
  assert.equal(
    corrupt.stateManager.evaluateRunClosure(corrupt.run.runId, CREATED_AT).code,
    TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS,
  );
  assert.deepEqual(corrupt.run, corruptBefore);
});

test('run closure evaluation validates timestamps and never changes run state', () => {
  const running = createStateFixture({
    blockOverrides: {
      S01: {
        lifecycleStatus: LIFECYCLE_STATUS.RUNNING,
        startedAt: '2026-11-25T09:00:01.000Z',
      },
    },
  });
  const runningBefore = copyState(running.run);
  assert.equal(
    running.stateManager.evaluateRunClosure(running.run.runId, CREATED_AT).code,
    TRANSITION_CODE.RUN_HAS_RUNNING_ENTITIES,
  );
  assert.deepEqual(running.run, runningBefore);

  const fixture = createStateFixture();
  const before = copyState(fixture.run);
  const invalidTimestamp = fixture.stateManager.evaluateRunClosure(
    fixture.run.runId,
    'not-a-timestamp',
  );
  assert.equal(invalidTimestamp.code, TRANSITION_CODE.OUTCOME_INVALID);
  assert.deepEqual(fixture.run, before);
  const decision = fixture.stateManager.evaluateRunClosure(fixture.run.runId, CREATED_AT);
  assert.equal(decision.allowed, true);
  assert.equal(decision.closedAt, CREATED_AT);
  assert.deepEqual(fixture.run, before);
  assert.equal(
    fixture.stateManager.evaluateRunClosure(fixture.run.runId, CREATED_AT).allowed,
    true,
  );
});

test('manager rejects unvalidated manifests and mismatched run snapshots', () => {
  const fixture = createStateFixture();
  assert.throws(() => createStateManager({
    ledgerReader: fixture.ledgerReader,
    manifestValidation: {},
  }), (error) => error.code === TRANSITION_CODE.MANIFEST_NOT_VALIDATED);

  assert.throws(() => createStateManager({
    ledgerReader: fixture.ledgerReader,
    manifestValidation: fixture.manifestValidation,
    manifestValidator: createManifestValidator(),
  }), (error) => error.code === TRANSITION_CODE.MANIFEST_NOT_VALIDATED);

  const mismatch = createStateFixture({
    transformRun(snapshot) {
      snapshot.manifestVersion = 'unsupported';
      return snapshot;
    },
  });
  assert.throws(
    () => mismatch.stateManager.getRunSnapshot(mismatch.run.runId),
    (error) => error.code === TRANSITION_CODE.RUN_MANIFEST_MISMATCH,
  );

  const wrongDigest = createStateFixture({
    transformRun(snapshot) {
      snapshot.manifestDigest = 'nexa-manifest-digest:v1:sha256:' + '0'.repeat(64);
      return snapshot;
    },
  });
  assert.throws(
    () => wrongDigest.stateManager.getRunSnapshot(wrongDigest.run.runId),
    (error) => error.code === TRANSITION_CODE.RUN_MANIFEST_MISMATCH,
  );
});
