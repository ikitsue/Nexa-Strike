'use strict';

const {
  API_DELIVERY_GUARANTEE,
  BUSINESS_RESULT,
  ERROR_CATEGORY,
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  OBSERVED_COVERAGE,
  REASON_CODE,
  RUN_STATUS,
  SLICE_POLICY,
  TEMPORAL_CONSISTENCY,
  validateOutcomeClassification,
} = require('./contracts');

const TERMINAL_EXECUTION_STATUSES = new Set([
  EXECUTION_STATUS.SUCCESS_COMPLETE,
  EXECUTION_STATUS.SUCCESS_LIMITED,
  EXECUTION_STATUS.INCOMPLETE,
  EXECUTION_STATUS.BLOCKED,
  EXECUTION_STATUS.ERROR,
  EXECUTION_STATUS.AMBIGUOUS,
  EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
]);

const OBSERVATION_KEYS = Object.freeze(['code', 'value']);
const OUTCOME_KEYS = Object.freeze([
  'apiDeliveryGuarantee',
  'blockingReasonCodes',
  'businessResult',
  'errorCategory',
  'executionStatus',
  'finishedAt',
  'inconsistencyCodes',
  'limitationCodes',
  'notApplicableReason',
  'observations',
  'observedCoverage',
  'temporalConsistency',
]);
const SAFE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertTimestamp(value, fieldName) {
  if (typeof value !== 'string'
    || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString() !== value) {
    throw new TypeError(`${fieldName} must be a canonical UTC ISO timestamp`);
  }
  return value;
}

function timestampOrNow(value, fieldName) {
  return value === undefined ? new Date().toISOString() : assertTimestamp(value, fieldName);
}

function createClosedRunCandidate(run, closedAt) {
  const normalizedClosedAt = timestampOrNow(closedAt, 'run.closedAt');
  return {
    ...run,
    status: RUN_STATUS.CLOSED,
    closedAt: normalizedClosedAt,
  };
}

function isSliceDeclared(blockDefinition, descriptor) {
  const policy = blockDefinition && blockDefinition.slicePolicy;
  if (!policy
    || ![SLICE_POLICY.FIXED, SLICE_POLICY.DISCOVERY].includes(policy.kind)
    || !Array.isArray(policy.slices)) {
    return false;
  }
  const descriptorKeys = [
    'sliceId',
    'identityVersion',
    'blockId',
    'scopeKey',
    'provenance',
    'coverage',
  ];
  return policy.slices.some((declared) => (
    declared
    && descriptorKeys.every((key) => declared[key] === descriptor[key])
  ));
}

function assertSafeCode(value, fieldName) {
  if (typeof value !== 'string' || !SAFE_CODE_PATTERN.test(value)) {
    throw new TypeError(`${fieldName} must be a safe uppercase code`);
  }
  return value;
}

function assertCodeArray(value, allowedValues, fieldName) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${fieldName} must be an array`);
  }
  const allowed = new Set(Object.values(allowedValues));
  return value.map((code) => {
    assertSafeCode(code, fieldName);
    if (!allowed.has(code)) {
      throw new TypeError(`${fieldName} contains an unsupported code`);
    }
    return code;
  });
}

function assertCodeList(value, fieldName) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${fieldName} must be an array`);
  }
  return value.map((code) => assertSafeCode(code, fieldName));
}

function normalizeObservations(observations = []) {
  if (!Array.isArray(observations)) {
    throw new TypeError('observations must be an array');
  }
  return observations.map((observation) => {
    if (!isPlainObject(observation)) {
      throw new TypeError('Each observation must be an object');
    }
    const keys = Object.keys(observation).sort();
    const expected = [...OBSERVATION_KEYS].sort();
    if (keys.length !== expected.length
      || keys.some((key, index) => key !== expected[index])) {
      throw new TypeError('Observation has missing or unsupported fields');
    }
    const code = assertSafeCode(observation.code, 'observation code');
    const { value } = observation;
    if (typeof value !== 'boolean'
      && !(typeof value === 'number' && Number.isFinite(value))) {
      throw new TypeError('Observation values must be finite numbers or booleans');
    }
    return { code, value };
  });
}

function validateOutcome(input, entityKind, isExcluded) {
  if (!isPlainObject(input)) {
    throw new TypeError('Outcome must be an object');
  }
  const keys = Object.keys(input).sort();
  const allowedKeys = new Set(OUTCOME_KEYS);
  if (keys.some((key) => !allowedKeys.has(key))) {
    throw new TypeError('Outcome contains unsupported fields');
  }
  if (!Object.hasOwn(input, 'executionStatus')) {
    throw new TypeError('Outcome requires executionStatus');
  }

  const classification = validateOutcomeClassification({
    executionStatus: input.executionStatus,
    businessResult: input.businessResult,
    notApplicableReason: input.notApplicableReason,
  });
  const { executionStatus, businessResult, notApplicableReason } = classification;
  if (!TERMINAL_EXECUTION_STATUSES.has(executionStatus)) {
    throw new TypeError('Outcome executionStatus is not a terminal execution status');
  }
  if (executionStatus === EXECUTION_STATUS.EXCLUDED_BY_SCOPE && !isExcluded) {
    throw new TypeError('Only excluded manifest blocks may use EXCLUDED_BY_SCOPE');
  }

  const errorCategory = input.errorCategory === undefined ? null : input.errorCategory;
  if (executionStatus === EXECUTION_STATUS.ERROR) {
    if (!Object.values(ERROR_CATEGORY).includes(errorCategory)) {
      throw new TypeError('ERROR requires a classified errorCategory');
    }
  } else if (errorCategory !== null) {
    throw new TypeError('errorCategory is only valid for ERROR');
  }

  const blockingReasonCodes = assertCodeArray(
    input.blockingReasonCodes === undefined ? [] : input.blockingReasonCodes,
    REASON_CODE,
    'blockingReasonCodes',
  );
  if (executionStatus === EXECUTION_STATUS.BLOCKED && blockingReasonCodes.length === 0) {
    throw new TypeError('BLOCKED requires at least one blocking reason code');
  }
  if (executionStatus !== EXECUTION_STATUS.BLOCKED && blockingReasonCodes.length > 0) {
    throw new TypeError('blockingReasonCodes are only valid for BLOCKED');
  }

  const observedCoverage = input.observedCoverage === undefined
    ? OBSERVED_COVERAGE.NOT_OBSERVED
    : input.observedCoverage;
  if (!Object.values(OBSERVED_COVERAGE).includes(observedCoverage)) {
    throw new TypeError('Unknown observed coverage');
  }
  const apiDeliveryGuarantee = input.apiDeliveryGuarantee === undefined
    ? API_DELIVERY_GUARANTEE.UNKNOWN
    : input.apiDeliveryGuarantee;
  if (!Object.values(API_DELIVERY_GUARANTEE).includes(apiDeliveryGuarantee)) {
    throw new TypeError('Unknown API delivery guarantee state');
  }
  const temporalConsistency = input.temporalConsistency === undefined
    ? TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE
    : input.temporalConsistency;
  if (!Object.values(TEMPORAL_CONSISTENCY).includes(temporalConsistency)) {
    throw new TypeError('Unknown temporal consistency state');
  }

  return {
    executionStatus,
    businessResult,
    notApplicableReason,
    observations: normalizeObservations(input.observations),
    observedCoverage,
    apiDeliveryGuarantee,
    temporalConsistency,
    blockingReasonCodes,
    limitationCodes: assertCodeList(
      input.limitationCodes === undefined ? [] : input.limitationCodes,
      'limitationCodes',
    ),
    inconsistencyCodes: assertCodeList(
      input.inconsistencyCodes === undefined ? [] : input.inconsistencyCodes,
      'inconsistencyCodes',
    ),
    errorCategory,
    finishedAt: timestampOrNow(input.finishedAt, `${entityKind}.finishedAt`),
  };
}

function validateOutcomeForEntity(entity, input, entityKind, isExcluded = false) {
  if (entity.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
    throw new Error(`${entityKind} is already finalized`);
  }
  const outcome = validateOutcome(input, entityKind, isExcluded);
  if (entity.lifecycleStatus === LIFECYCLE_STATUS.PLANNED
    && ![
      EXECUTION_STATUS.BLOCKED,
      EXECUTION_STATUS.ERROR,
    ].includes(outcome.executionStatus)) {
    throw new Error(`${entityKind} must be RUNNING before this outcome`);
  }
  if (entity.startedAt && Date.parse(outcome.finishedAt) < Date.parse(entity.startedAt)) {
    throw new TypeError(`${entityKind}.finishedAt cannot precede startedAt`);
  }
  if (Date.parse(outcome.finishedAt) < Date.parse(entity.createdAt)) {
    throw new TypeError(`${entityKind}.finishedAt cannot precede createdAt`);
  }
  return outcome;
}

module.exports = Object.freeze({
  timestampOrNow,
  createClosedRunCandidate,
  isSliceDeclared,
  validateOutcomeForEntity,
});
