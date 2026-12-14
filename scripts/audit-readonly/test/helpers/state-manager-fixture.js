'use strict';

const {
  API_DELIVERY_GUARANTEE,
  BUSINESS_RESULT,
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  LOGICAL_COVERAGE,
  NOT_APPLICABLE_REASON,
  OBSERVED_COVERAGE,
  REASON_CODE,
  RUN_STATUS,
  TEMPORAL_CONSISTENCY,
} = require('../../contracts');
const { createDependencyManager } = require('../../dependency-manager');
const { MANIFEST } = require('../../manifest');
const {
  getManifestIdentity,
  validateManifest,
} = require('../../manifest-validator');
const {
  createDependencyStateReader,
  createStateManager,
} = require('../../state-manager');

const CREATED_AT = '2026-11-25T09:00:00.000Z';

function copyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeSyntheticSlice(overrides = {}) {
  return {
    sliceId: 'fixture-slice',
    lifecycleStatus: LIFECYCLE_STATUS.PLANNED,
    executionStatus: null,
    businessResult: null,
    logicalCoverage: LOGICAL_COVERAGE.DECLARED,
    observedCoverage: OBSERVED_COVERAGE.NOT_OBSERVED,
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.UNKNOWN,
    temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
    createdAt: CREATED_AT,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function createSyntheticRun(manifestValidation, {
  status = RUN_STATUS.OPEN,
  blockOverrides = {},
} = {}) {
  const manifestIdentity = getManifestIdentity(manifestValidation);
  const blocks = manifestValidation.manifest.blocks.map((definition) => {
    const excluded = definition.scopeActivation === 'EXCLUDED_BY_SCOPE';
    const block = {
      blockId: definition.id,
      blockVersion: definition.blockVersion === undefined ? null : definition.blockVersion,
      definitionRevision: definition.definitionRevision === undefined
        ? null
        : definition.definitionRevision,
      dependencies: [...definition.dependencies],
      excluded,
      lifecycleStatus: excluded ? LIFECYCLE_STATUS.FINALIZED : LIFECYCLE_STATUS.PLANNED,
      executionStatus: excluded ? EXECUTION_STATUS.EXCLUDED_BY_SCOPE : null,
      businessResult: excluded ? BUSINESS_RESULT.NOT_APPLICABLE : null,
      notApplicableReason: excluded ? NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE : null,
      logicalCoverage: LOGICAL_COVERAGE.DECLARED,
      observedCoverage: OBSERVED_COVERAGE.NOT_OBSERVED,
      apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.UNKNOWN,
      temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
      blockingReasonCodes: [],
      limitationCodes: [],
      inconsistencyCodes: [],
      errorCategory: null,
      observations: [],
      resultAbsenceReason: excluded ? null : REASON_CODE.NOT_STARTED,
      createdAt: CREATED_AT,
      startedAt: null,
      finishedAt: excluded ? CREATED_AT : null,
      slices: [],
    };
    return Object.assign(block, blockOverrides[definition.id]);
  });
  const run = {
    runId: 'fixture-run',
    manifestVersion: manifestValidation.manifestVersion,
    manifestClassification: manifestValidation.manifestClassification,
    manifestDigest: manifestIdentity.manifestDigest,
    manifestSnapshot: manifestValidation.manifest,
    status,
    temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
    snapshot: null,
    createdAt: CREATED_AT,
    closedAt: status === RUN_STATUS.CLOSED ? CREATED_AT : null,
    blocks,
  };
  return run;
}

function updateEntityFromOutcome(entity, outcome) {
  entity.lifecycleStatus = LIFECYCLE_STATUS.FINALIZED;
  entity.executionStatus = outcome.executionStatus;
  entity.businessResult = outcome.businessResult === undefined ? null : outcome.businessResult;
  entity.notApplicableReason = outcome.notApplicableReason || null;
  entity.observations = outcome.observations || [];
  entity.observedCoverage = outcome.observedCoverage || OBSERVED_COVERAGE.NOT_OBSERVED;
  entity.apiDeliveryGuarantee = outcome.apiDeliveryGuarantee || API_DELIVERY_GUARANTEE.UNKNOWN;
  entity.temporalConsistency = outcome.temporalConsistency
    || TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE;
  entity.blockingReasonCodes = outcome.blockingReasonCodes || [];
  entity.limitationCodes = outcome.limitationCodes || [];
  entity.inconsistencyCodes = outcome.inconsistencyCodes || [];
  entity.errorCategory = outcome.errorCategory || null;
  entity.finishedAt = outcome.finishedAt || CREATED_AT;
  entity.resultAbsenceReason = outcome.executionStatus === EXECUTION_STATUS.BLOCKED
    ? entity.blockingReasonCodes[0]
    : outcome.executionStatus === EXECUTION_STATUS.ERROR
      ? REASON_CODE.TECHNICAL_ERROR
      : outcome.executionStatus === EXECUTION_STATUS.AMBIGUOUS
        ? REASON_CODE.DELIVERY_AMBIGUOUS
        : null;
}

function createStateFixture({
  status = RUN_STATUS.OPEN,
  blockOverrides = {},
  transformRun,
} = {}) {
  const manifestValidation = validateManifest(MANIFEST);
  const run = createSyntheticRun(manifestValidation, { status, blockOverrides });
  const ledgerReader = Object.freeze({
    getRun(runId) {
      if (runId !== run.runId) {
        throw new RangeError('Unknown fixture run');
      }
      const snapshot = copyJson(run);
      snapshot.manifestSnapshot = run.manifestSnapshot;
      return transformRun ? transformRun(snapshot) : snapshot;
    },
  });
  const stateManager = createStateManager({
    ledgerReader,
    manifestValidation,
  });
  const dependencyStateReader = createDependencyStateReader(stateManager);
  const dependencyManager = createDependencyManager({ stateManager: dependencyStateReader });

  return {
    dependencyManager,
    dependencyStateReader,
    ledgerReader,
    manifestValidation,
    run,
    stateManager,
  };
}

// These local states exercise decision logic; they are not execution evidence or proofs.
function setSyntheticBlockState(run, blockId, outcome, {
  startedAt = null,
  lifecycleStatus = LIFECYCLE_STATUS.FINALIZED,
} = {}) {
  const block = run.blocks.find((entry) => entry.blockId === blockId);
  if (!block) {
    throw new RangeError('Unknown fixture block');
  }
  block.startedAt = startedAt;
  updateEntityFromOutcome(block, outcome);
  block.lifecycleStatus = lifecycleStatus;
}

module.exports = Object.freeze({
  CREATED_AT,
  createStateFixture,
  makeSyntheticSlice,
  setSyntheticBlockState,
});
