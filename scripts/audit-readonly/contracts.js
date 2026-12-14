'use strict';

const {
  SLICE_IDENTITY_VERSION,
  createStableSliceId,
} = require('./fingerprints');

const EXECUTION_STATUS = Object.freeze({
  SUCCESS_COMPLETE: 'SUCCESS_COMPLETE',
  SUCCESS_LIMITED: 'SUCCESS_LIMITED',
  INCOMPLETE: 'INCOMPLETE',
  BLOCKED: 'BLOCKED',
  ERROR: 'ERROR',
  AMBIGUOUS: 'AMBIGUOUS',
  EXCLUDED_BY_SCOPE: 'EXCLUDED_BY_SCOPE',
});

const BUSINESS_RESULT = Object.freeze({
  PASS: 'PASS',
  FAIL: 'FAIL',
  INDETERMINATE: 'INDETERMINATE',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
});

const NOT_APPLICABLE_REASON = Object.freeze({
  EXCLUDED_BY_SCOPE: 'EXCLUDED_BY_SCOPE',
  PRECONDITION_NOT_MET: 'PRECONDITION_NOT_MET',
  CONTROL_NOT_RELEVANT: 'CONTROL_NOT_RELEVANT',
  NOT_REQUIRED_BY_CONTRACT: 'NOT_REQUIRED_BY_CONTRACT',
  OTHER_REDACTED: 'OTHER_REDACTED',
});

const SCOPE_ACTIVATION = Object.freeze({
  IN_SCOPE: 'IN_SCOPE',
  EXCLUDED_BY_SCOPE: 'EXCLUDED_BY_SCOPE',
});

const EXECUTION_CAPABILITY = Object.freeze({
  NONE: 'NONE',
});

const SLICE_PROVENANCE = Object.freeze({
  MANIFEST_FIXED: 'MANIFEST_FIXED',
  DISCOVERY_COMPLETE: 'DISCOVERY_COMPLETE',
  DISCOVERY_INCOMPLETE: 'DISCOVERY_INCOMPLETE',
});

const SLICE_COVERAGE = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  DECLARED: 'DECLARED',
});

const SLICE_POLICY = Object.freeze({
  UNSEGMENTED: 'UNSEGMENTED',
  FIXED: 'FIXED',
  DISCOVERY: 'DISCOVERY',
});

const SLICE_DISCOVERY_COMPLETENESS = Object.freeze({
  COMPLETE: 'COMPLETE',
  INCOMPLETE: 'INCOMPLETE',
  UNKNOWN: 'UNKNOWN',
});

const SLICE_DESCRIPTOR_INPUT_KEYS = Object.freeze([
  'blockId',
  'scopeKey',
  'provenance',
]);

const RUN_STATUS = Object.freeze({
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
});

const LIFECYCLE_STATUS = Object.freeze({
  PLANNED: 'PLANNED',
  RUNNING: 'RUNNING',
  FINALIZED: 'FINALIZED',
});

const LOGICAL_COVERAGE = Object.freeze({
  DECLARED: 'DECLARED',
  UNKNOWN: 'UNKNOWN',
});

const OBSERVED_COVERAGE = Object.freeze({
  NOT_OBSERVED: 'NOT_OBSERVED',
  PARTIAL: 'PARTIAL',
  MATCHED_DECLARED_EXPECTED_COUNT: 'MATCHED_DECLARED_EXPECTED_COUNT',
  UNKNOWN: 'UNKNOWN',
});

const API_DELIVERY_GUARANTEE = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  NOT_DOCUMENTED: 'NOT_DOCUMENTED',
  DOCUMENTED_COMPLETE_REPORTED: 'DOCUMENTED_COMPLETE_REPORTED',
  DOCUMENTED_LIMITED_REPORTED: 'DOCUMENTED_LIMITED_REPORTED',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
});

const TEMPORAL_CONSISTENCY = Object.freeze({
  NO_SHARED_SNAPSHOT_GUARANTEE: 'NO_SHARED_SNAPSHOT_GUARANTEE',
  INCONSISTENCY_OBSERVED: 'INCONSISTENCY_OBSERVED',
});

const REASON_CODE = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  DEPENDENCY_NOT_SATISFIED: 'DEPENDENCY_NOT_SATISFIED',
  PREFLIGHT_FAILED: 'PREFLIGHT_FAILED',
  USER_ABORTED: 'USER_ABORTED',
  DELIVERY_AMBIGUOUS: 'DELIVERY_AMBIGUOUS',
  TECHNICAL_ERROR: 'TECHNICAL_ERROR',
  OTHER_REDACTED: 'OTHER_REDACTED',
});

const ERROR_CATEGORY = Object.freeze({
  TRANSPORT: 'TRANSPORT',
  HTTP_STATUS: 'HTTP_STATUS',
  RESPONSE_PARSE: 'RESPONSE_PARSE',
  RESPONSE_VALIDATION: 'RESPONSE_VALIDATION',
  CLIENT: 'CLIENT',
  OTHER_REDACTED: 'OTHER_REDACTED',
});

function validateOutcomeClassification(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Outcome classification must be an object');
  }
  const allowedKeys = ['executionStatus', 'businessResult', 'notApplicableReason'];
  const keys = Object.keys(input).sort();
  if (keys.some((key) => !allowedKeys.includes(key))) {
    throw new TypeError('Outcome classification contains unsupported fields');
  }
  if (!Object.hasOwn(input, 'executionStatus')
    || !Object.values(EXECUTION_STATUS).includes(input.executionStatus)) {
    throw new TypeError('Unknown or missing execution status');
  }

  const { executionStatus } = input;
  const businessResult = input.businessResult === undefined ? null : input.businessResult;
  const notApplicableReason = input.notApplicableReason === undefined
    ? null
    : input.notApplicableReason;
  if (businessResult !== null && !Object.values(BUSINESS_RESULT).includes(businessResult)) {
    throw new TypeError('Unknown business result');
  }
  if (notApplicableReason !== null
    && !Object.values(NOT_APPLICABLE_REASON).includes(notApplicableReason)) {
    throw new TypeError('Unknown NOT_APPLICABLE reason');
  }

  if ([EXECUTION_STATUS.SUCCESS_COMPLETE, EXECUTION_STATUS.SUCCESS_LIMITED].includes(executionStatus)
    && businessResult === null) {
    throw new TypeError(`${executionStatus} requires an explicit business result`);
  }
  if ([EXECUTION_STATUS.INCOMPLETE, EXECUTION_STATUS.AMBIGUOUS].includes(executionStatus)
    && businessResult !== BUSINESS_RESULT.INDETERMINATE) {
    throw new TypeError(`${executionStatus} requires INDETERMINATE business result`);
  }
  if ([EXECUTION_STATUS.BLOCKED, EXECUTION_STATUS.ERROR].includes(executionStatus)
    && businessResult !== null
    && businessResult !== BUSINESS_RESULT.INDETERMINATE) {
    throw new TypeError(`${executionStatus} cannot carry a definitive business result`);
  }
  if (businessResult === BUSINESS_RESULT.FAIL
    && ![EXECUTION_STATUS.SUCCESS_COMPLETE, EXECUTION_STATUS.SUCCESS_LIMITED].includes(executionStatus)) {
    throw new TypeError('FAIL is a business result, not an execution error or block');
  }
  if (executionStatus === EXECUTION_STATUS.EXCLUDED_BY_SCOPE
    && (businessResult !== BUSINESS_RESULT.NOT_APPLICABLE
      || notApplicableReason !== NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE)) {
    throw new TypeError('EXCLUDED_BY_SCOPE requires NOT_APPLICABLE with an exclusion reason');
  }
  if (businessResult === BUSINESS_RESULT.NOT_APPLICABLE && notApplicableReason === null) {
    throw new TypeError('NOT_APPLICABLE requires an explicit coded reason');
  }
  if (businessResult !== BUSINESS_RESULT.NOT_APPLICABLE && notApplicableReason !== null) {
    throw new TypeError('NOT_APPLICABLE reason is only valid for NOT_APPLICABLE');
  }
  if (notApplicableReason === NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE
    && executionStatus !== EXECUTION_STATUS.EXCLUDED_BY_SCOPE) {
    throw new TypeError('Exclusion reason requires EXCLUDED_BY_SCOPE status');
  }
  if (businessResult === BUSINESS_RESULT.NOT_APPLICABLE
    && ![
      EXECUTION_STATUS.SUCCESS_COMPLETE,
      EXECUTION_STATUS.SUCCESS_LIMITED,
      EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
    ].includes(executionStatus)) {
    throw new TypeError(`${executionStatus} cannot be classified as NOT_APPLICABLE`);
  }

  return Object.freeze({
    executionStatus,
    businessResult,
    notApplicableReason,
  });
}

function createSliceDescriptor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Slice descriptor must be an object');
  }

  const keys = Object.keys(input).sort();
  const expectedKeys = [...SLICE_DESCRIPTOR_INPUT_KEYS].sort();
  if (keys.length !== expectedKeys.length
    || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new TypeError('Slice descriptor has missing or unsupported fields');
  }

  for (const key of ['blockId', 'scopeKey']) {
    if (typeof input[key] !== 'string' || input[key].length === 0) {
      throw new TypeError(`${key} must be a non-empty string`);
    }
  }

  if (!Object.values(SLICE_PROVENANCE).includes(input.provenance)) {
    throw new TypeError('Unknown slice provenance');
  }

  const coverage = input.provenance === SLICE_PROVENANCE.DISCOVERY_INCOMPLETE
    ? SLICE_COVERAGE.UNKNOWN
    : SLICE_COVERAGE.DECLARED;

  return Object.freeze({
    sliceId: createStableSliceId({
      blockId: input.blockId,
      scopeKey: input.scopeKey,
    }),
    identityVersion: SLICE_IDENTITY_VERSION,
    blockId: input.blockId,
    scopeKey: input.scopeKey,
    provenance: input.provenance,
    coverage,
  });
}

function readSliceDescriptor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Stored slice descriptor must be an object');
  }

  const keys = Object.keys(input).sort();
  const legacyKeys = ['blockId', 'coverage', 'provenance', 'scopeKey', 'sliceId'].sort();
  const currentKeys = [...legacyKeys, 'identityVersion'].sort();
  const isLegacy = keys.length === legacyKeys.length
    && keys.every((key, index) => key === legacyKeys[index]);
  const isCurrent = keys.length === currentKeys.length
    && keys.every((key, index) => key === currentKeys[index]);
  if (!isLegacy && !isCurrent) {
    throw new TypeError('Stored slice descriptor has missing or unsupported fields');
  }

  for (const key of ['sliceId', 'blockId', 'scopeKey']) {
    if (typeof input[key] !== 'string' || input[key].length === 0) {
      throw new TypeError(`${key} must be a non-empty string`);
    }
  }
  if (!Object.values(SLICE_PROVENANCE).includes(input.provenance)) {
    throw new TypeError('Unknown slice provenance');
  }
  if (isCurrent) {
    if (input.identityVersion !== SLICE_IDENTITY_VERSION) {
      throw new TypeError('Unsupported slice identity version');
    }
    const expectedId = createStableSliceId({
      blockId: input.blockId,
      scopeKey: input.scopeKey,
    });
    if (input.sliceId !== expectedId) {
      throw new TypeError('Stored slice ID does not match its stable identity');
    }
  }

  const expectedCoverage = input.provenance === SLICE_PROVENANCE.DISCOVERY_INCOMPLETE
    ? SLICE_COVERAGE.UNKNOWN
    : SLICE_COVERAGE.DECLARED;
  if (input.coverage !== expectedCoverage) {
    throw new TypeError('Stored slice coverage conflicts with its provenance');
  }

  return Object.freeze({ ...input });
}

module.exports = Object.freeze({
  EXECUTION_STATUS,
  BUSINESS_RESULT,
  NOT_APPLICABLE_REASON,
  RUN_STATUS,
  LIFECYCLE_STATUS,
  LOGICAL_COVERAGE,
  OBSERVED_COVERAGE,
  API_DELIVERY_GUARANTEE,
  TEMPORAL_CONSISTENCY,
  REASON_CODE,
  ERROR_CATEGORY,
  validateOutcomeClassification,
  SCOPE_ACTIVATION,
  EXECUTION_CAPABILITY,
  SLICE_PROVENANCE,
  SLICE_COVERAGE,
  SLICE_POLICY,
  SLICE_DISCOVERY_COMPLETENESS,
  createSliceDescriptor,
  readSliceDescriptor,
});
