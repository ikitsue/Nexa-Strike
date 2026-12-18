'use strict';

const { TextDecoder } = require('node:util');
const {
  API_DELIVERY_GUARANTEE,
  BUSINESS_RESULT,
  EXECUTION_STATUS,
  OBSERVED_COVERAGE,
  validateOutcomeClassification,
} = require('./contracts');
const {
  isManifestValidator,
  isValidatedManifestResult,
  VALIDATION_STATE,
} = require('./manifest-validator');

const VALIDATION_STAGE_STATUS = Object.freeze({
  PASS: 'PASS',
  FAIL: 'FAIL',
  UNKNOWN: 'UNKNOWN',
  NOT_RUN: 'NOT_RUN',
});

const TRANSPORT_DISPATCH_STATE = Object.freeze({
  NOT_SENT: 'NOT_SENT',
  SENT: 'SENT',
  POSSIBLY_SENT: 'POSSIBLY_SENT',
  UNKNOWN: 'UNKNOWN',
});

const TRANSPORT_OUTCOME = Object.freeze({
  NOT_ATTEMPTED: 'NOT_ATTEMPTED',
  RESPONSE_RECEIVED: 'RESPONSE_RECEIVED',
  TRANSPORT_ERROR: 'TRANSPORT_ERROR',
  TIMEOUT: 'TIMEOUT',
  CANCELLED: 'CANCELLED',
  UNKNOWN: 'UNKNOWN',
});

const FRAMING_STATUS = Object.freeze({
  COMPLETE: 'COMPLETE',
  INCOMPLETE: 'INCOMPLETE',
  UNKNOWN: 'UNKNOWN',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
});

const TRUNCATION_STATUS = Object.freeze({
  DETECTED: 'DETECTED',
  NOT_DETECTED: 'NOT_DETECTED',
  UNKNOWN: 'UNKNOWN',
});

const RESPONSE_VALIDATION_CODE = Object.freeze({
  MANIFEST_NOT_VALIDATED: 'MANIFEST_NOT_VALIDATED',
  BLOCK_NOT_FOUND: 'BLOCK_NOT_FOUND',
  TRANSPORT_OBSERVATION_ABSENT: 'TRANSPORT_OBSERVATION_ABSENT',
  TRANSPORT_OBSERVATION_INVALID: 'TRANSPORT_OBSERVATION_INVALID',
  REQUEST_NOT_DISPATCHED: 'REQUEST_NOT_DISPATCHED',
  TRANSPORT_ERROR: 'TRANSPORT_ERROR',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  REQUEST_CANCELLED: 'REQUEST_CANCELLED',
  TRANSPORT_OUTCOME_UNKNOWN: 'TRANSPORT_OUTCOME_UNKNOWN',
  HTTP_STATUS_SEMANTICS_UNVERIFIED: 'HTTP_STATUS_SEMANTICS_UNVERIFIED',
  HTTP_FRAMING_INCOMPLETE: 'HTTP_FRAMING_INCOMPLETE',
  HTTP_FRAMING_UNKNOWN: 'HTTP_FRAMING_UNKNOWN',
  HTTP_LENGTH_MISMATCH: 'HTTP_LENGTH_MISMATCH',
  RESPONSE_BODY_LENGTH_MISMATCH: 'RESPONSE_BODY_LENGTH_MISMATCH',
  RESPONSE_BODY_LENGTH_UNVERIFIABLE: 'RESPONSE_BODY_LENGTH_UNVERIFIABLE',
  RESPONSE_BODY_WITHOUT_DISPATCH: 'RESPONSE_BODY_WITHOUT_DISPATCH',
  RESPONSE_BODY_ABSENT: 'RESPONSE_BODY_ABSENT',
  RESPONSE_BODY_EMPTY: 'RESPONSE_BODY_EMPTY',
  RESPONSE_BODY_BYTES_INVALID: 'RESPONSE_BODY_BYTES_INVALID',
  RESPONSE_ENCODING_INVALID: 'RESPONSE_ENCODING_INVALID',
  RESPONSE_JSON_INVALID: 'RESPONSE_JSON_INVALID',
  RESPONSE_CONTRACT_UNDEFINED: 'RESPONSE_CONTRACT_UNDEFINED',
  RESPONSE_SCHEMA_UNAVAILABLE: 'RESPONSE_SCHEMA_UNAVAILABLE',
  JSON_SYNTAX_NOT_PASSED: 'JSON_SYNTAX_NOT_PASSED',
  CARDINALITY_CONTRACT_UNDEFINED: 'CARDINALITY_CONTRACT_UNDEFINED',
  CARDINALITY_EVIDENCE_NOT_PROVIDED: 'CARDINALITY_EVIDENCE_NOT_PROVIDED',
  CARDINALITY_EVIDENCE_INVALID: 'CARDINALITY_EVIDENCE_INVALID',
  CARDINALITY_STRUCTURE_PROOF_UNAVAILABLE: 'CARDINALITY_STRUCTURE_PROOF_UNAVAILABLE',
  CARDINALITY_MISMATCH: 'CARDINALITY_MISMATCH',
  CARDINALITY_SENTINEL_INVALID: 'CARDINALITY_SENTINEL_INVALID',
  CARDINALITY_SENTINEL_INCONSISTENT: 'CARDINALITY_SENTINEL_INCONSISTENT',
  CARDINALITY_WITNESS_MISSING: 'CARDINALITY_WITNESS_MISSING',
  EXHAUSTIVENESS_EVIDENCE_INVALID: 'EXHAUSTIVENESS_EVIDENCE_INVALID',
  EXHAUSTIVENESS_NOT_ESTABLISHED: 'EXHAUSTIVENESS_NOT_ESTABLISHED',
  EXHAUSTIVENESS_PREREQUISITES_NOT_PASSED: 'EXHAUSTIVENESS_PREREQUISITES_NOT_PASSED',
  API_DELIVERY_REPORTED_ONLY: 'API_DELIVERY_REPORTED_ONLY',
  SOURCE_VISIBILITY_UNVERIFIED: 'SOURCE_VISIBILITY_UNVERIFIED',
  CARDINALITY_MATCH_NOT_EXHAUSTIVENESS: 'CARDINALITY_MATCH_NOT_EXHAUSTIVENESS',
  RESPONSE_TRUNCATION_DETECTED: 'RESPONSE_TRUNCATION_DETECTED',
  OBSERVED_COVERAGE_PARTIAL: 'OBSERVED_COVERAGE_PARTIAL',
});

const TRANSPORT_OBSERVATION_KEYS = Object.freeze([
  'dispatchState',
  'outcome',
  'httpStatus',
  'framingStatus',
  'receivedByteCount',
  'declaredByteCount',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function unique(values) {
  return [...new Set(values)];
}

function makeStage(status, reasonCodes = [], observations = {}, limitations = []) {
  return Object.freeze({
    status,
    reasonCodes: Object.freeze(unique(reasonCodes)),
    observations: Object.freeze({ ...observations }),
    limitations: Object.freeze(unique(limitations)),
  });
}

function makeStructureStage(
  status,
  reasonCodes,
  observations,
  limitations,
  evidenceStore,
  cardinalityEvidence,
) {
  const stage = makeStage(status, reasonCodes, observations, limitations);
  if (status === VALIDATION_STAGE_STATUS.PASS
    && evidenceStore instanceof WeakMap
    && isPlainObject(cardinalityEvidence)
    && Number.isSafeInteger(cardinalityEvidence.receivedCount)
    && cardinalityEvidence.receivedCount >= 0
    && Array.isArray(cardinalityEvidence.sentinelValues)
    && cardinalityEvidence.sentinelValues.every((value) => (
      Number.isSafeInteger(value) && value >= 0
    ))) {
    evidenceStore.set(stage, Object.freeze({
      receivedCount: cardinalityEvidence.receivedCount,
      sentinelValues: Object.freeze([...cardinalityEvidence.sentinelValues]),
    }));
  }
  return stage;
}

function makeExhaustivenessStage(
  status,
  reasonCodes,
  observations,
  limitations,
  evidenceStore,
  proof,
) {
  const stage = makeStage(status, reasonCodes, observations, limitations);
  if (evidenceStore instanceof WeakMap && isPlainObject(proof)) {
    const proofFields = [
      'contractValidated',
      'partialityDemonstrated',
      'partialityEvidenceVerified',
      'deliveryVerified',
      'coverageVerified',
      'scopeDeclaredBeforeExecution',
      'completeWithinDeclaredScope',
      'noGlobalExtrapolation',
      'globalExhaustivenessVerified',
    ];
    const sanitizedProof = {};
    for (const field of proofFields) {
      if (typeof proof[field] === 'boolean') {
        sanitizedProof[field] = proof[field];
      }
    }
    if (proof.scopeKind === 'LIMITED' || proof.scopeKind === 'GLOBAL') {
      sanitizedProof.scopeKind = proof.scopeKind;
    }
    evidenceStore.set(stage, Object.freeze(sanitizedProof));
  }
  return stage;
}

function rootTypeOf(value) {
  if (Array.isArray(value)) {
    return 'ARRAY';
  }
  if (value === null) {
    return 'NULL';
  }
  if (typeof value === 'object') {
    return 'OBJECT';
  }
  if (typeof value === 'string') {
    return 'STRING';
  }
  if (typeof value === 'number') {
    return 'NUMBER';
  }
  return 'BOOLEAN';
}

function normalizedTransportObservations(input) {
  const unknownObservations = {
    dispatchState: TRANSPORT_DISPATCH_STATE.UNKNOWN,
    outcome: TRANSPORT_OUTCOME.UNKNOWN,
    framingStatus: FRAMING_STATUS.UNKNOWN,
  };
  if (!isPlainObject(input)) {
    return { valid: false, observations: unknownObservations };
  }

  const keys = Object.keys(input);
  if (keys.some((key) => !TRANSPORT_OBSERVATION_KEYS.includes(key))) {
    return { valid: false, observations: unknownObservations };
  }

  const dispatchState = input.dispatchState;
  const outcome = input.outcome;
  const framingStatus = input.framingStatus === undefined
    ? FRAMING_STATUS.UNKNOWN
    : input.framingStatus;
  if (!Object.values(TRANSPORT_DISPATCH_STATE).includes(dispatchState)
    || !Object.values(TRANSPORT_OUTCOME).includes(outcome)
    || !Object.values(FRAMING_STATUS).includes(framingStatus)) {
    return { valid: false, observations: unknownObservations };
  }

  const observations = {
    dispatchState,
    outcome,
    framingStatus,
  };

  if (Object.hasOwn(input, 'httpStatus')) {
    if (!Number.isInteger(input.httpStatus) || input.httpStatus < 100 || input.httpStatus > 599) {
      return { valid: false, observations: unknownObservations };
    }
    observations.httpStatus = input.httpStatus;
  }
  for (const [inputKey, outputKey] of [
    ['receivedByteCount', 'receivedByteCount'],
    ['declaredByteCount', 'declaredByteCount'],
  ]) {
    if (Object.hasOwn(input, inputKey)) {
      const value = input[inputKey];
      if ((inputKey === 'receivedByteCount' && !Number.isSafeInteger(value))
        || (inputKey === 'declaredByteCount'
          && value !== null
          && !Number.isSafeInteger(value))
        || (value !== null && value < 0)) {
        return { valid: false, observations: unknownObservations };
      }
      observations[outputKey] = value;
    }
  }

  if (outcome === TRANSPORT_OUTCOME.RESPONSE_RECEIVED) {
    if (dispatchState !== TRANSPORT_DISPATCH_STATE.SENT
      || !Object.hasOwn(observations, 'httpStatus')
      || framingStatus === FRAMING_STATUS.NOT_APPLICABLE) {
      return { valid: false, observations: unknownObservations };
    }
  } else if (Object.hasOwn(observations, 'httpStatus')) {
    return { valid: false, observations: unknownObservations };
  }

  if (outcome === TRANSPORT_OUTCOME.NOT_ATTEMPTED
    && dispatchState !== TRANSPORT_DISPATCH_STATE.NOT_SENT) {
    return { valid: false, observations: unknownObservations };
  }
  if (outcome !== TRANSPORT_OUTCOME.RESPONSE_RECEIVED
    && framingStatus !== FRAMING_STATUS.NOT_APPLICABLE
    && framingStatus !== FRAMING_STATUS.UNKNOWN) {
    return { valid: false, observations: unknownObservations };
  }
  return { valid: true, observations };
}

function TransportObservationValidator(input) {
  if (input === undefined) {
    return makeStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.TRANSPORT_OBSERVATION_ABSENT],
      {
        dispatchState: TRANSPORT_DISPATCH_STATE.UNKNOWN,
        outcome: TRANSPORT_OUTCOME.UNKNOWN,
        framingStatus: FRAMING_STATUS.UNKNOWN,
      },
    );
  }

  const normalized = normalizedTransportObservations(input);
  if (!normalized.valid) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.TRANSPORT_OBSERVATION_INVALID],
      normalized.observations,
      [RESPONSE_VALIDATION_CODE.HTTP_STATUS_SEMANTICS_UNVERIFIED],
    );
  }

  const { observations } = normalized;
  if (observations.outcome === TRANSPORT_OUTCOME.NOT_ATTEMPTED) {
    return makeStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED],
      observations,
    );
  }
  if (observations.outcome === TRANSPORT_OUTCOME.TRANSPORT_ERROR) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.TRANSPORT_ERROR],
      observations,
    );
  }
  if (observations.outcome === TRANSPORT_OUTCOME.TIMEOUT) {
    const reasonCodes = [RESPONSE_VALIDATION_CODE.REQUEST_TIMEOUT];
    if (observations.dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT) {
      reasonCodes.push(RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED);
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      reasonCodes,
      observations,
    );
  }
  if (observations.outcome === TRANSPORT_OUTCOME.CANCELLED) {
    const reasonCodes = [RESPONSE_VALIDATION_CODE.REQUEST_CANCELLED];
    if (observations.dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT) {
      reasonCodes.push(RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED);
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      reasonCodes,
      observations,
      [RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED],
    );
  }
  if (observations.outcome !== TRANSPORT_OUTCOME.RESPONSE_RECEIVED) {
    const reasonCodes = [RESPONSE_VALIDATION_CODE.TRANSPORT_OUTCOME_UNKNOWN];
    if (observations.dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT) {
      reasonCodes.push(RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED);
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      reasonCodes,
      observations,
    );
  }
  if (observations.framingStatus === FRAMING_STATUS.INCOMPLETE) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.HTTP_FRAMING_INCOMPLETE],
      observations,
    );
  }
  if (observations.framingStatus === FRAMING_STATUS.UNKNOWN) {
    return makeStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.HTTP_FRAMING_UNKNOWN],
      observations,
      [RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED],
    );
  }
  if (observations.receivedByteCount !== undefined
    && observations.declaredByteCount !== undefined
    && observations.declaredByteCount !== null
    && observations.receivedByteCount !== observations.declaredByteCount) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.HTTP_LENGTH_MISMATCH],
      observations,
    );
  }

  return makeStage(
    VALIDATION_STAGE_STATUS.PASS,
    [],
    observations,
    [
      RESPONSE_VALIDATION_CODE.HTTP_STATUS_SEMANTICS_UNVERIFIED,
      RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED,
    ],
  );
}

function isKnownNotSentObservation(observations) {
  return observations.dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT
    && [
      TRANSPORT_OUTCOME.NOT_ATTEMPTED,
      TRANSPORT_OUTCOME.TRANSPORT_ERROR,
      TRANSPORT_OUTCOME.TIMEOUT,
      TRANSPORT_OUTCOME.CANCELLED,
      TRANSPORT_OUTCOME.UNKNOWN,
    ].includes(observations.outcome);
}

function reconcileTransportBodyLength(transportStage, bodyBytes) {
  const observations = transportStage.observations;
  const observedCounts = [
    observations.receivedByteCount,
    observations.declaredByteCount,
  ].filter((value) => Number.isSafeInteger(value) && value >= 0);

  if (bodyBytes !== undefined && isKnownNotSentObservation(observations)) {
    const reasonCodes = [
      ...transportStage.reasonCodes,
      RESPONSE_VALIDATION_CODE.RESPONSE_BODY_WITHOUT_DISPATCH,
    ];
    if (!(Buffer.isBuffer(bodyBytes) || bodyBytes instanceof Uint8Array)) {
      reasonCodes.push(RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_UNVERIFIABLE);
    } else if (observedCounts.some((count) => count !== bodyBytes.byteLength)) {
      reasonCodes.push(RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_MISMATCH);
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      reasonCodes,
      observations,
      transportStage.limitations,
    );
  }

  if (observedCounts.length === 0) {
    return transportStage;
  }

  if (bodyBytes !== undefined
    && !(Buffer.isBuffer(bodyBytes) || bodyBytes instanceof Uint8Array)) {
    return makeStage(
      transportStage.status === VALIDATION_STAGE_STATUS.FAIL
        ? VALIDATION_STAGE_STATUS.FAIL
        : VALIDATION_STAGE_STATUS.UNKNOWN,
      [...transportStage.reasonCodes, RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_UNVERIFIABLE],
      observations,
      transportStage.limitations,
    );
  }

  const actualByteLength = bodyBytes === undefined ? 0 : bodyBytes.byteLength;
  if (observedCounts.some((count) => count !== actualByteLength)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [...transportStage.reasonCodes, RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_MISMATCH],
      observations,
      transportStage.limitations,
    );
  }
  return transportStage;
}

function JsonSyntaxValidator(bodyBytes) {
  if (bodyBytes === undefined) {
    return makeStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.RESPONSE_BODY_ABSENT],
      { bodyPresent: false },
    );
  }
  if (!(Buffer.isBuffer(bodyBytes) || bodyBytes instanceof Uint8Array)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.RESPONSE_BODY_BYTES_INVALID],
      { bodyPresent: true },
    );
  }

  const bytes = Buffer.from(bodyBytes);
  const baseObservations = {
    bodyPresent: true,
    byteLength: bytes.length,
  };
  if (bytes.length === 0) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.RESPONSE_BODY_EMPTY],
      baseObservations,
    );
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.RESPONSE_ENCODING_INVALID],
      baseObservations,
    );
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.RESPONSE_JSON_INVALID],
      baseObservations,
    );
  }

  const result = makeStage(
    VALIDATION_STAGE_STATUS.PASS,
    [],
    {
      ...baseObservations,
      jsonRootType: rootTypeOf(value),
      ...(Array.isArray(value) ? { observedRootArrayLength: value.length } : {}),
    },
    [RESPONSE_VALIDATION_CODE.RESPONSE_CONTRACT_UNDEFINED],
  );
  return result;
}

function validateResponseBodySyntax(transportStage, bodyBytes) {
  if (bodyBytes !== undefined && isKnownNotSentObservation(transportStage.observations)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.RESPONSE_BODY_WITHOUT_DISPATCH],
      {
        bodyPresent: true,
        ...(Buffer.isBuffer(bodyBytes) || bodyBytes instanceof Uint8Array
          ? { byteLength: bodyBytes.byteLength }
          : {}),
      },
    );
  }
  return JsonSyntaxValidator(bodyBytes);
}

function validateResponseStructure(
  { syntaxStage, responseContractState } = {},
  structureEvidence,
) {
  if (!syntaxStage || syntaxStage.status !== VALIDATION_STAGE_STATUS.PASS) {
    return makeStructureStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.JSON_SYNTAX_NOT_PASSED],
      { responseContractState: responseContractState || VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED },
      [],
      structureEvidence,
    );
  }

  if (responseContractState === VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED) {
    return makeStructureStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.RESPONSE_CONTRACT_UNDEFINED],
      {
        responseContractState,
        observedJsonRootType: syntaxStage.observations.jsonRootType || 'UNKNOWN',
      },
      [RESPONSE_VALIDATION_CODE.RESPONSE_SCHEMA_UNAVAILABLE],
      structureEvidence,
    );
  }
  return makeStructureStage(
    VALIDATION_STAGE_STATUS.UNKNOWN,
    [RESPONSE_VALIDATION_CODE.RESPONSE_SCHEMA_UNAVAILABLE],
    {
      responseContractState: 'UNSUPPORTED_CONTRACT_STATE',
      observedJsonRootType: syntaxStage.observations.jsonRootType || 'UNKNOWN',
    },
    [],
    structureEvidence,
  );
}

function ResponseStructureValidator(input) {
  return validateResponseStructure(input);
}

function validateCardinality({
  structureStage,
  expectedRowCount,
  syntaxStage,
} = {}, structureEvidence) {
  const observedRootArrayLength = syntaxStage
    && syntaxStage.observations
    && syntaxStage.observations.jsonRootType === 'ARRAY'
    ? syntaxStage.observations.observedRootArrayLength
    : undefined;
  const observations = {
    ...(typeof expectedRowCount === 'number' || expectedRowCount === 'dynamic'
      ? { expectedRowCount }
      : {}),
    ...(observedRootArrayLength === undefined ? {} : { observedRootArrayLength }),
  };

  const structureStatus = structureStage && structureStage.status;
  if (structureStage !== undefined
    && (!structureStage || !Object.values(VALIDATION_STAGE_STATUS).includes(structureStatus))) {
    return makeStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_EVIDENCE_INVALID],
      observations,
    );
  }
  if (structureStatus !== VALIDATION_STAGE_STATUS.PASS) {
    return makeStage(
      structureStatus === VALIDATION_STAGE_STATUS.NOT_RUN
        ? VALIDATION_STAGE_STATUS.NOT_RUN
        : VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_CONTRACT_UNDEFINED],
      observations,
    );
  }
  const normalizedEvidence = structureEvidence && structureEvidence.get(structureStage);
  if (!isPlainObject(normalizedEvidence)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_STRUCTURE_PROOF_UNAVAILABLE],
      observations,
    );
  }

  // Evidence is normalized by a contract-bound structure check; raw JSON is never inspected here.
  const evidenceKeys = Object.keys(normalizedEvidence).sort();
  const expectedEvidenceKeys = ['receivedCount', 'sentinelValues'];
  if (evidenceKeys.length !== expectedEvidenceKeys.length
    || evidenceKeys.some((key, index) => key !== expectedEvidenceKeys[index])
    || !Number.isSafeInteger(normalizedEvidence.receivedCount)
    || normalizedEvidence.receivedCount < 0
    || !Array.isArray(normalizedEvidence.sentinelValues)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_EVIDENCE_INVALID],
      observations,
    );
  }

  let expectedCount = expectedRowCount;
  const sentinelValues = normalizedEvidence.sentinelValues;
  if (expectedRowCount === 'dynamic') {
    if (sentinelValues.length === 0) {
      return makeStage(
        VALIDATION_STAGE_STATUS.FAIL,
        [RESPONSE_VALIDATION_CODE.CARDINALITY_WITNESS_MISSING],
        { ...observations, receivedCount: normalizedEvidence.receivedCount },
      );
    }
    if (sentinelValues.some((value) => !Number.isSafeInteger(value) || value < 0)) {
      return makeStage(
        VALIDATION_STAGE_STATUS.FAIL,
        [RESPONSE_VALIDATION_CODE.CARDINALITY_SENTINEL_INVALID],
        { ...observations, receivedCount: normalizedEvidence.receivedCount },
      );
    }
    if (sentinelValues.some((value) => value !== sentinelValues[0])) {
      return makeStage(
        VALIDATION_STAGE_STATUS.FAIL,
        [RESPONSE_VALIDATION_CODE.CARDINALITY_SENTINEL_INCONSISTENT],
        { ...observations, receivedCount: normalizedEvidence.receivedCount },
      );
    }
    expectedCount = sentinelValues[0];
  } else if (!Number.isSafeInteger(expectedRowCount) || expectedRowCount < 0) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_EVIDENCE_INVALID],
      observations,
    );
  } else if (sentinelValues.some((value) => value !== expectedRowCount)) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_SENTINEL_INCONSISTENT],
      { ...observations, receivedCount: normalizedEvidence.receivedCount },
    );
  }

  const resultObservations = {
    ...observations,
    expectedCount,
    receivedCount: normalizedEvidence.receivedCount,
  };
  if (normalizedEvidence.receivedCount !== expectedCount) {
    return makeStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.CARDINALITY_MISMATCH],
      resultObservations,
    );
  }
  return makeStage(VALIDATION_STAGE_STATUS.PASS, [], resultObservations);
}

function CardinalityValidator(input) {
  return validateCardinality(input);
}

function validateExhaustiveness(input = {}, evidenceStore, verifiedProof) {
  const source = isPlainObject(input) ? input : {};
  const allowedKeys = [
    'structureStatus',
    'cardinalityStatus',
    'apiDeliveryGuarantee',
    'observedCoverage',
    'truncationStatus',
  ];
  const validStatuses = Object.values(VALIDATION_STAGE_STATUS);
  const malformedInput = !isPlainObject(input)
    || Object.keys(source).some((key) => !allowedKeys.includes(key))
    || (source.structureStatus !== undefined && !validStatuses.includes(source.structureStatus))
    || (source.cardinalityStatus !== undefined && !validStatuses.includes(source.cardinalityStatus))
    || (source.apiDeliveryGuarantee !== undefined
      && !Object.values(API_DELIVERY_GUARANTEE).includes(source.apiDeliveryGuarantee))
    || (source.observedCoverage !== undefined
      && !Object.values(OBSERVED_COVERAGE).includes(source.observedCoverage))
    || (source.truncationStatus !== undefined
      && !Object.values(TRUNCATION_STATUS).includes(source.truncationStatus));
  const structureStatus = source.structureStatus;
  const cardinalityStatus = source.cardinalityStatus;
  const apiDeliveryGuarantee = source.apiDeliveryGuarantee === undefined
    ? API_DELIVERY_GUARANTEE.UNKNOWN
    : source.apiDeliveryGuarantee;
  const observedCoverage = source.observedCoverage === undefined
    ? OBSERVED_COVERAGE.NOT_OBSERVED
    : source.observedCoverage;
  const truncationStatus = source.truncationStatus === undefined
    ? TRUNCATION_STATUS.UNKNOWN
    : source.truncationStatus;
  const observations = {
    apiDeliveryGuarantee: Object.values(API_DELIVERY_GUARANTEE).includes(apiDeliveryGuarantee)
      ? apiDeliveryGuarantee
      : API_DELIVERY_GUARANTEE.UNKNOWN,
    observedCoverage: Object.values(OBSERVED_COVERAGE).includes(observedCoverage)
      ? observedCoverage
      : OBSERVED_COVERAGE.UNKNOWN,
    truncationStatus: Object.values(TRUNCATION_STATUS).includes(truncationStatus)
      ? truncationStatus
      : TRUNCATION_STATUS.UNKNOWN,
  };

  if (malformedInput) {
    return makeExhaustivenessStage(
      VALIDATION_STAGE_STATUS.UNKNOWN,
      [RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_EVIDENCE_INVALID],
      observations,
      [],
      evidenceStore,
    );
  }
  if (observations.truncationStatus === TRUNCATION_STATUS.DETECTED) {
    return makeExhaustivenessStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.RESPONSE_TRUNCATION_DETECTED],
      observations,
      [],
      evidenceStore,
      verifiedProof,
    );
  }
  if (observations.observedCoverage === OBSERVED_COVERAGE.PARTIAL) {
    return makeExhaustivenessStage(
      VALIDATION_STAGE_STATUS.FAIL,
      [RESPONSE_VALIDATION_CODE.OBSERVED_COVERAGE_PARTIAL],
      observations,
      [],
      evidenceStore,
      verifiedProof,
    );
  }
  if (structureStatus === VALIDATION_STAGE_STATUS.NOT_RUN
    || cardinalityStatus === VALIDATION_STAGE_STATUS.NOT_RUN) {
    return makeExhaustivenessStage(
      VALIDATION_STAGE_STATUS.NOT_RUN,
      [RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_PREREQUISITES_NOT_PASSED],
      observations,
      [],
      evidenceStore,
    );
  }

  const reasonCodes = [];
  if (observations.apiDeliveryGuarantee
    === API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED
    || observations.apiDeliveryGuarantee
    === API_DELIVERY_GUARANTEE.DOCUMENTED_LIMITED_REPORTED) {
    reasonCodes.push(RESPONSE_VALIDATION_CODE.API_DELIVERY_REPORTED_ONLY);
  } else {
    reasonCodes.push(RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED);
  }
  reasonCodes.push(RESPONSE_VALIDATION_CODE.SOURCE_VISIBILITY_UNVERIFIED);
  if (observations.observedCoverage === OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT) {
    reasonCodes.push(RESPONSE_VALIDATION_CODE.CARDINALITY_MATCH_NOT_EXHAUSTIVENESS);
  }
  if (observations.truncationStatus !== TRUNCATION_STATUS.DETECTED) {
    reasonCodes.push(RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED);
  }

  return makeExhaustivenessStage(
    VALIDATION_STAGE_STATUS.UNKNOWN,
    reasonCodes,
    observations,
    [RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED],
    evidenceStore,
  );
}

function ExhaustivenessValidator(input) {
  return validateExhaustiveness(input);
}

function classifyExecutionStatus({
  transportStage,
  syntaxStage,
  structureStage,
  cardinalityStage,
  exhaustivenessStage,
  responseContractState,
  exhaustivenessEvidence,
}) {
  const transport = transportStage.observations;
  const dispatchState = transport.dispatchState;
  const outcome = transport.outcome;
  if (((outcome === TRANSPORT_OUTCOME.TIMEOUT
      || outcome === TRANSPORT_OUTCOME.CANCELLED)
      && dispatchState !== TRANSPORT_DISPATCH_STATE.NOT_SENT)
    || (outcome === TRANSPORT_OUTCOME.TRANSPORT_ERROR
      && dispatchState !== TRANSPORT_DISPATCH_STATE.NOT_SENT)
    || (transport.framingStatus === FRAMING_STATUS.INCOMPLETE
      && dispatchState !== TRANSPORT_DISPATCH_STATE.NOT_SENT)
    || (transport.framingStatus === FRAMING_STATUS.UNKNOWN
      && outcome === TRANSPORT_OUTCOME.RESPONSE_RECEIVED
      && dispatchState === TRANSPORT_DISPATCH_STATE.SENT)) {
    return EXECUTION_STATUS.AMBIGUOUS;
  }
  if (outcome === TRANSPORT_OUTCOME.UNKNOWN
    && dispatchState !== TRANSPORT_DISPATCH_STATE.NOT_SENT) {
    return EXECUTION_STATUS.AMBIGUOUS;
  }
  if (outcome === TRANSPORT_OUTCOME.TRANSPORT_ERROR) {
    return EXECUTION_STATUS.ERROR;
  }
  if (outcome === TRANSPORT_OUTCOME.NOT_ATTEMPTED
    || (outcome === TRANSPORT_OUTCOME.UNKNOWN
      && dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT)
    || ((outcome === TRANSPORT_OUTCOME.TIMEOUT
      || outcome === TRANSPORT_OUTCOME.CANCELLED)
      && dispatchState === TRANSPORT_DISPATCH_STATE.NOT_SENT)) {
    return EXECUTION_STATUS.BLOCKED;
  }
  if (transportStage.status === VALIDATION_STAGE_STATUS.FAIL
    && dispatchState === TRANSPORT_DISPATCH_STATE.SENT) {
    return EXECUTION_STATUS.AMBIGUOUS;
  }
  if (responseContractState === VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED) {
    return EXECUTION_STATUS.BLOCKED;
  }
  if (syntaxStage.status === VALIDATION_STAGE_STATUS.FAIL
    || structureStage.status === VALIDATION_STAGE_STATUS.FAIL
    || cardinalityStage.status === VALIDATION_STAGE_STATUS.FAIL) {
    return EXECUTION_STATUS.ERROR;
  }
  if (exhaustivenessStage.status === VALIDATION_STAGE_STATUS.FAIL) {
    const proof = exhaustivenessEvidence && exhaustivenessEvidence.get(exhaustivenessStage);
    if (proof && proof.contractValidated === true
      && proof.partialityDemonstrated === true
      && proof.partialityEvidenceVerified === true) {
      return EXECUTION_STATUS.INCOMPLETE;
    }
    return EXECUTION_STATUS.BLOCKED;
  }
  if (transportStage.status === VALIDATION_STAGE_STATUS.PASS
    && syntaxStage.status === VALIDATION_STAGE_STATUS.PASS
    && structureStage.status === VALIDATION_STAGE_STATUS.PASS
    && cardinalityStage.status === VALIDATION_STAGE_STATUS.PASS
    && exhaustivenessStage.status === VALIDATION_STAGE_STATUS.PASS) {
    const proof = exhaustivenessEvidence && exhaustivenessEvidence.get(exhaustivenessStage);
    if (!proof || proof.contractValidated !== true
      || proof.deliveryVerified !== true
      || proof.coverageVerified !== true) {
      return EXECUTION_STATUS.BLOCKED;
    }
    if (proof.scopeKind === 'LIMITED'
      && proof.scopeDeclaredBeforeExecution === true
      && proof.completeWithinDeclaredScope === true
      && proof.noGlobalExtrapolation === true) {
      return EXECUTION_STATUS.SUCCESS_LIMITED;
    }
    if (proof.scopeKind === 'GLOBAL'
      && proof.globalExhaustivenessVerified === true) {
      return EXECUTION_STATUS.SUCCESS_COMPLETE;
    }
  }
  return EXECUTION_STATUS.BLOCKED;
}

function ResponseValidator({ manifestValidation, manifestValidator, blockId } = {}) {
  const isOwnedManifestValidation = manifestValidator === undefined
    ? isValidatedManifestResult(manifestValidation)
    : isManifestValidator(manifestValidator)
      && manifestValidator.isValidatedManifestResult(manifestValidation);
  if (!isOwnedManifestValidation) {
    const error = new Error(RESPONSE_VALIDATION_CODE.MANIFEST_NOT_VALIDATED);
    error.code = RESPONSE_VALIDATION_CODE.MANIFEST_NOT_VALIDATED;
    throw error;
  }
  const block = manifestValidation.manifest.blocks.find((entry) => entry.id === blockId);
  if (!block) {
    const error = new Error(RESPONSE_VALIDATION_CODE.BLOCK_NOT_FOUND);
    error.code = RESPONSE_VALIDATION_CODE.BLOCK_NOT_FOUND;
    throw error;
  }

  // These maps are private to this validator instance; external stage-shaped objects carry no proof.
  const structureEvidence = new WeakMap();
  const exhaustivenessEvidence = new WeakMap();

  function validate({ transportObservation, bodyBytes } = {}) {
    const transportStage = reconcileTransportBodyLength(
      TransportObservationValidator(transportObservation),
      bodyBytes,
    );
    const syntaxStage = validateResponseBodySyntax(transportStage, bodyBytes);
    const responseContractState = manifestValidation.states.responseContract;
    const structureStage = validateResponseStructure(
      { syntaxStage, responseContractState },
      structureEvidence,
    );
    const cardinalityStage = validateCardinality({
      structureStage,
      expectedRowCount: block.expectedOutput.rowCount,
      syntaxStage,
    }, structureEvidence);
    const exhaustivenessStage = validateExhaustiveness({
      structureStatus: structureStage.status,
      cardinalityStatus: cardinalityStage.status,
    }, exhaustivenessEvidence);

    const executionStatus = classifyExecutionStatus({
      transportStage,
      syntaxStage,
      structureStage,
      cardinalityStage,
      exhaustivenessStage,
      responseContractState,
      exhaustivenessEvidence,
    });
    const businessResult = [
      EXECUTION_STATUS.INCOMPLETE,
      EXECUTION_STATUS.AMBIGUOUS,
    ].includes(executionStatus)
      ? BUSINESS_RESULT.INDETERMINATE
      : null;
    const classification = validateOutcomeClassification({
      executionStatus,
      businessResult,
    });
    const stages = Object.freeze({
      transport: transportStage,
      syntax: syntaxStage,
      structure: structureStage,
      cardinality: cardinalityStage,
      exhaustiveness: exhaustivenessStage,
    });
    const reasonCodes = unique([
      VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
      ...(responseContractState === VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED
        ? [RESPONSE_VALIDATION_CODE.RESPONSE_CONTRACT_UNDEFINED]
        : []),
      ...Object.values(stages).flatMap((stage) => stage.reasonCodes),
    ]);
    const limitations = unique([
      ...Object.values(stages).flatMap((stage) => stage.limitations),
      RESPONSE_VALIDATION_CODE.HTTP_STATUS_SEMANTICS_UNVERIFIED,
      RESPONSE_VALIDATION_CODE.SOURCE_VISIBILITY_UNVERIFIED,
      RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_NOT_ESTABLISHED,
    ]);

    return Object.freeze({
      blockId,
      manifestVersion: manifestValidation.manifestVersion,
      responseContractState,
      planningState: manifestValidation.states.planning,
      planningAuthorized: false,
      executionStatus: classification.executionStatus,
      businessResult: classification.businessResult,
      stages,
      reasonCodes: Object.freeze(reasonCodes),
      limitations: Object.freeze(limitations),
    });
  }

  return Object.freeze({ validate });
}

module.exports = Object.freeze({
  VALIDATION_STAGE_STATUS,
  TRANSPORT_DISPATCH_STATE,
  TRANSPORT_OUTCOME,
  FRAMING_STATUS,
  TRUNCATION_STATUS,
  RESPONSE_VALIDATION_CODE,
  TransportObservationValidator,
  JsonSyntaxValidator,
  ResponseStructureValidator,
  CardinalityValidator,
  ExhaustivenessValidator,
  ResponseValidator,
});
