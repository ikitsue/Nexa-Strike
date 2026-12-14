'use strict';

const CURRENT_SLICE_ID_PATTERN = /^slice:v\d+:[A-Z][A-Z0-9]{0,15}:[a-f0-9]{64}$/;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function redactedIdentifier(sliceId) {
  return CURRENT_SLICE_ID_PATTERN.test(sliceId) ? sliceId : 'LEGACY_ID_REDACTED';
}

function buildRedactedExport(run) {
  const blocks = [...run.blocks.values()].map((block) => ({
    blockId: block.blockId,
    blockVersion: block.blockVersion,
    definitionRevision: block.definitionRevision,
    dependencies: [...block.dependencies],
    fingerprint: block.fingerprint,
    lifecycleStatus: block.lifecycleStatus,
    executionStatus: block.executionStatus,
    businessResult: block.businessResult,
    notApplicableReason: block.notApplicableReason,
    logicalCoverage: block.logicalCoverage,
    observedCoverage: block.observedCoverage,
    apiDeliveryGuarantee: block.apiDeliveryGuarantee,
    temporalConsistency: block.temporalConsistency,
    blockingReasonCodes: [...block.blockingReasonCodes],
    limitationCodes: [...block.limitationCodes],
    inconsistencyCodes: [...block.inconsistencyCodes],
    errorCategory: block.errorCategory,
    observations: block.observations.map((observation) => ({ ...observation })),
    resultAbsenceReason: block.resultAbsenceReason,
    createdAt: block.createdAt,
    startedAt: block.startedAt,
    finishedAt: block.finishedAt,
    slices: [...block.slices.values()].map((slice) => ({
      sliceId: redactedIdentifier(slice.sliceId),
      identityVersion: slice.identityVersion,
      blockId: slice.blockId,
      provenance: slice.provenance,
      logicalCoverage: slice.logicalCoverage,
      observedCoverage: slice.observedCoverage,
      apiDeliveryGuarantee: slice.apiDeliveryGuarantee,
      temporalConsistency: slice.temporalConsistency,
      fingerprint: slice.fingerprint,
      lifecycleStatus: slice.lifecycleStatus,
      executionStatus: slice.executionStatus,
      businessResult: slice.businessResult,
      notApplicableReason: slice.notApplicableReason,
      blockingReasonCodes: [...slice.blockingReasonCodes],
      limitationCodes: [...slice.limitationCodes],
      inconsistencyCodes: [...slice.inconsistencyCodes],
      errorCategory: slice.errorCategory,
      observations: slice.observations.map((observation) => ({ ...observation })),
      resultAbsenceReason: slice.resultAbsenceReason,
      createdAt: slice.createdAt,
      startedAt: slice.startedAt,
      finishedAt: slice.finishedAt,
    })),
  }));
  return deepFreeze({
    exportFormatVersion: 1,
    runId: run.runId,
    manifestVersion: run.manifestVersion,
    manifestClassification: run.manifestClassification,
    status: run.status,
    temporalConsistency: run.temporalConsistency,
    snapshot: null,
    createdAt: run.createdAt,
    closedAt: run.closedAt,
    blocks,
  });
}

module.exports = Object.freeze({ buildRedactedExport });
