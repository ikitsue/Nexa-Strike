'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  API_DELIVERY_GUARANTEE,
  BUSINESS_RESULT,
  EXECUTION_STATUS,
  OBSERVED_COVERAGE,
} = require('../contracts');
const { MANIFEST } = require('../manifest');
const {
  createManifestValidator,
  validateManifest,
  VALIDATION_STATE,
} = require('../manifest-validator');
const {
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
} = require('../response-validator');

function createValidator(blockId = 'S01') {
  return ResponseValidator({
    manifestValidation: validateManifest(MANIFEST),
    blockId,
  });
}

function receivedResponse(overrides = {}) {
  return {
    dispatchState: TRANSPORT_DISPATCH_STATE.SENT,
    outcome: TRANSPORT_OUTCOME.RESPONSE_RECEIVED,
    httpStatus: 201,
    framingStatus: FRAMING_STATUS.COMPLETE,
    ...overrides,
  };
}

test('requires a validated manifest and a known block', () => {
  assert.throws(
    () => ResponseValidator({ manifestValidation: {}, blockId: 'S01' }),
    (error) => error.code === RESPONSE_VALIDATION_CODE.MANIFEST_NOT_VALIDATED,
  );
  assert.throws(
    () => ResponseValidator({
      manifestValidation: validateManifest(MANIFEST),
      blockId: 'UNKNOWN',
    }),
    (error) => error.code === RESPONSE_VALIDATION_CODE.BLOCK_NOT_FOUND,
  );
});

test('response validation rejects a result owned by another validator instance', () => {
  const validation = validateManifest(MANIFEST);
  const otherValidator = createManifestValidator();

  assert.throws(
    () => ResponseValidator({
      manifestValidation: validation,
      manifestValidator: otherValidator,
      blockId: 'S01',
    }),
    (error) => error.code === RESPONSE_VALIDATION_CODE.MANIFEST_NOT_VALIDATED,
  );
});

test('an absent body is distinct from an empty body and a JSON empty array', () => {
  const validator = createValidator();
  const transportObservation = receivedResponse();

  const absent = validator.validate({ transportObservation });
  const empty = validator.validate({
    transportObservation,
    bodyBytes: Buffer.alloc(0),
  });
  const emptyArray = validator.validate({
    transportObservation,
    bodyBytes: Buffer.from('[]', 'utf8'),
  });

  assert.equal(absent.stages.syntax.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.ok(absent.stages.syntax.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_ABSENT,
  ));
  assert.equal(empty.stages.syntax.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.ok(empty.stages.syntax.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_EMPTY,
  ));
  assert.equal(emptyArray.stages.syntax.status, VALIDATION_STAGE_STATUS.PASS);
  assert.equal(emptyArray.stages.syntax.observations.jsonRootType, 'ARRAY');
  assert.equal(emptyArray.stages.syntax.observations.observedRootArrayLength, 0);
  assert.equal(emptyArray.stages.structure.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(emptyArray.stages.cardinality.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(emptyArray.stages.exhaustiveness.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(emptyArray.executionStatus, EXECUTION_STATUS.BLOCKED);
});

test('invalid UTF-8 and invalid JSON are recorded without exposing parser errors', () => {
  const validator = createValidator();
  const transportObservation = receivedResponse();
  const invalidUtf8 = validator.validate({
    transportObservation,
    bodyBytes: Buffer.from([0xC3, 0x28]),
  });
  const invalidJson = validator.validate({
    transportObservation,
    bodyBytes: Buffer.from('{', 'utf8'),
  });

  assert.ok(invalidUtf8.stages.syntax.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_ENCODING_INVALID,
  ));
  assert.ok(invalidJson.stages.syntax.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_JSON_INVALID,
  ));
  assert.equal(invalidUtf8.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.equal(invalidJson.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.doesNotMatch(JSON.stringify(invalidJson), /Unexpected end|position \d+/i);
});

test('unknown JSON structures and root types remain UNKNOWN without an API schema', () => {
  const validator = createValidator();
  const transportObservation = receivedResponse();
  const objectResult = validator.validate({
    transportObservation,
    bodyBytes: Buffer.from('{"candidate":true}', 'utf8'),
  });
  const scalarResult = validator.validate({
    transportObservation,
    bodyBytes: Buffer.from('"candidate"', 'utf8'),
  });

  for (const result of [objectResult, scalarResult]) {
    assert.equal(result.stages.syntax.status, VALIDATION_STAGE_STATUS.PASS);
    assert.equal(result.stages.structure.status, VALIDATION_STAGE_STATUS.UNKNOWN);
    assert.ok(result.stages.structure.reasonCodes.includes(
      RESPONSE_VALIDATION_CODE.RESPONSE_CONTRACT_UNDEFINED,
    ));
    assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED);
  }
  assert.equal(objectResult.stages.structure.observations.observedJsonRootType, 'OBJECT');
  assert.equal(scalarResult.stages.structure.observations.observedJsonRootType, 'STRING');
});

test('fabricated or cross-validation cardinality evidence cannot produce PASS', () => {
  const syntaxStage = JsonSyntaxValidator(Buffer.from('[{}]', 'utf8'));
  const actualStructureStage = ResponseStructureValidator({
    syntaxStage,
    responseContractState: VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED,
  });
  const fabricatedStage = Object.freeze({
    status: VALIDATION_STAGE_STATUS.PASS,
    observations: Object.freeze({ jsonRootType: 'ARRAY' }),
  });
  const forgedCount = CardinalityValidator({
    structureStage: fabricatedStage,
    expectedRowCount: 1,
    normalizedEvidence: { receivedCount: 1, sentinelValues: [] },
    syntaxStage,
  });
  const forgedSentinel = CardinalityValidator({
    structureStage: fabricatedStage,
    expectedRowCount: 'dynamic',
    normalizedEvidence: { receivedCount: 2, sentinelValues: [2, 3] },
    syntaxStage,
  });
  const crossValidation = CardinalityValidator({
    structureStage: actualStructureStage,
    expectedRowCount: 1,
    normalizedEvidence: { receivedCount: 1, sentinelValues: [] },
    syntaxStage,
  });

  for (const result of [forgedCount, forgedSentinel, crossValidation]) {
    assert.equal(result.status, VALIDATION_STAGE_STATUS.UNKNOWN);
    assert.notEqual(result.status, VALIDATION_STAGE_STATUS.PASS);
  }
  assert.ok(forgedCount.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.CARDINALITY_STRUCTURE_PROOF_UNAVAILABLE,
  ));
  assert.equal(actualStructureStage.status, VALIDATION_STAGE_STATUS.UNKNOWN);
});

test('transport byte counts must agree with the actual body, preserving body absence', () => {
  const validator = createValidator();
  const matching = validator.validate({
    transportObservation: receivedResponse({
      receivedByteCount: 2,
      declaredByteCount: 2,
    }),
    bodyBytes: Buffer.from('[]', 'utf8'),
  });
  const mismatch = validator.validate({
    transportObservation: receivedResponse({
      receivedByteCount: 1,
      declaredByteCount: 1,
    }),
    bodyBytes: Buffer.from('[]', 'utf8'),
  });
  const absentZero = validator.validate({
    transportObservation: receivedResponse({
      receivedByteCount: 0,
      declaredByteCount: 0,
    }),
  });
  const absentPositive = validator.validate({
    transportObservation: receivedResponse({
      receivedByteCount: 2,
      declaredByteCount: 2,
    }),
  });
  const emptyBytes = validator.validate({
    transportObservation: receivedResponse({
      receivedByteCount: 0,
      declaredByteCount: 0,
    }),
    bodyBytes: Buffer.alloc(0),
  });

  assert.equal(matching.stages.transport.status, VALIDATION_STAGE_STATUS.PASS);
  assert.equal(mismatch.stages.transport.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.ok(mismatch.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_MISMATCH,
  ));
  assert.equal(mismatch.executionStatus, EXECUTION_STATUS.AMBIGUOUS);
  assert.equal(absentZero.stages.syntax.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.equal(absentZero.stages.transport.status, VALIDATION_STAGE_STATUS.PASS);
  assert.equal(absentPositive.stages.syntax.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.ok(absentPositive.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_MISMATCH,
  ));
  assert.equal(emptyBytes.stages.syntax.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.equal(emptyBytes.stages.transport.status, VALIDATION_STAGE_STATUS.PASS);

  const invalidBodyType = validator.validate({
    transportObservation: receivedResponse({ receivedByteCount: 2 }),
    bodyBytes: '[]',
  });
  assert.equal(invalidBodyType.stages.syntax.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.ok(invalidBodyType.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_UNVERIFIABLE,
  ));
});

test('transport byte counts reject invalid types, ranges and non-integers', () => {
  for (const count of [-1, 1.5, NaN, Infinity, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    const result = TransportObservationValidator(receivedResponse({
      receivedByteCount: count,
    }));
    assert.equal(result.status, VALIDATION_STAGE_STATUS.FAIL, String(count));
    assert.ok(result.reasonCodes.includes(
      RESPONSE_VALIDATION_CODE.TRANSPORT_OBSERVATION_INVALID,
    ));
  }
  for (const count of [-1, 1.5, NaN, Infinity, '2', Number.MAX_SAFE_INTEGER + 1]) {
    const result = TransportObservationValidator(receivedResponse({
      declaredByteCount: count,
    }));
    assert.equal(result.status, VALIDATION_STAGE_STATUS.FAIL, `declared ${String(count)}`);
    assert.ok(result.reasonCodes.includes(
      RESPONSE_VALIDATION_CODE.TRANSPORT_OBSERVATION_INVALID,
    ));
  }

  const nullDeclared = TransportObservationValidator(receivedResponse({
    declaredByteCount: null,
  }));
  assert.equal(nullDeclared.status, VALIDATION_STAGE_STATUS.PASS);
});

test('timeouts and cancellations before dispatch reject every supplied body', () => {
  const validator = createValidator();
  const outcomes = [
    TRANSPORT_OUTCOME.NOT_ATTEMPTED,
    TRANSPORT_OUTCOME.TIMEOUT,
    TRANSPORT_OUTCOME.CANCELLED,
  ];
  const bodies = [
    [undefined, VALIDATION_STAGE_STATUS.NOT_RUN],
    [Buffer.alloc(0), VALIDATION_STAGE_STATUS.NOT_RUN],
    [Buffer.from('[]', 'utf8'), VALIDATION_STAGE_STATUS.NOT_RUN],
  ];

  for (const outcome of outcomes) {
    for (const [bodyBytes, expectedSyntaxStatus] of bodies) {
      const result = validator.validate({
        transportObservation: {
          dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
          outcome,
          framingStatus: FRAMING_STATUS.UNKNOWN,
        },
        bodyBytes,
      });

      assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED, outcome);
      assert.equal(result.stages.syntax.status, expectedSyntaxStatus, outcome);
      if (bodyBytes !== undefined) {
        assert.equal(result.stages.structure.status, VALIDATION_STAGE_STATUS.NOT_RUN, outcome);
        assert.equal(result.stages.cardinality.status, VALIDATION_STAGE_STATUS.NOT_RUN, outcome);
        assert.equal(result.stages.exhaustiveness.status, VALIDATION_STAGE_STATUS.NOT_RUN, outcome);
        assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_COMPLETE, outcome);
        assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_LIMITED, outcome);
        assert.ok(result.stages.transport.reasonCodes.includes(
          RESPONSE_VALIDATION_CODE.RESPONSE_BODY_WITHOUT_DISPATCH,
        ));
        assert.ok(result.stages.syntax.reasonCodes.includes(
          RESPONSE_VALIDATION_CODE.RESPONSE_BODY_WITHOUT_DISPATCH,
        ));
        assert.equal(result.stages.syntax.observations.jsonRootType, undefined);
      }
    }
  }
});

test('contradictory transport/body observations cannot validate later stages', () => {
  const result = createValidator().validate({
    transportObservation: {
      dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
      outcome: TRANSPORT_OUTCOME.TIMEOUT,
      framingStatus: FRAMING_STATUS.UNKNOWN,
      receivedByteCount: 1,
      declaredByteCount: 1,
    },
    bodyBytes: Buffer.from('[]', 'utf8'),
  });

  assert.equal(result.stages.transport.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.ok(result.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_WITHOUT_DISPATCH,
  ));
  assert.ok(result.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.RESPONSE_BODY_LENGTH_MISMATCH,
  ));
  assert.equal(result.stages.syntax.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.equal(result.stages.structure.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.equal(result.stages.cardinality.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.equal(result.stages.exhaustiveness.status, VALIDATION_STAGE_STATUS.NOT_RUN);
  assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_COMPLETE);
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_LIMITED);
});

test('a syntactically valid response with no known HTTP status contract remains blocked', () => {
  const result = createValidator().validate({
    transportObservation: receivedResponse({ httpStatus: 418 }),
    bodyBytes: Buffer.from('[]', 'utf8'),
  });

  assert.equal(result.stages.transport.status, VALIDATION_STAGE_STATUS.PASS);
  assert.equal(result.stages.structure.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.equal(result.planningAuthorized, false);
  assert.equal(result.planningState, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
  assert.ok(result.reasonCodes.includes(VALIDATION_STATE.PLANNING_NOT_AUTHORIZED));
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_COMPLETE);
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_LIMITED);
});

test('detected truncation after dispatch remains AMBIGUOUS', () => {
  const result = createValidator().validate({
    transportObservation: receivedResponse({
      framingStatus: FRAMING_STATUS.INCOMPLETE,
      receivedByteCount: 2,
    }),
    bodyBytes: Buffer.from('[]', 'utf8'),
  });

  assert.equal(result.stages.transport.status, VALIDATION_STAGE_STATUS.FAIL);
  assert.equal(result.stages.syntax.status, VALIDATION_STAGE_STATUS.PASS);
  assert.ok(result.stages.transport.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.HTTP_FRAMING_INCOMPLETE,
  ));
  assert.equal(result.executionStatus, EXECUTION_STATUS.AMBIGUOUS);
  assert.equal(result.businessResult, BUSINESS_RESULT.INDETERMINATE);
});

test('timeout and cancellation respect known and unknown dispatch states', () => {
  const validator = createValidator();
  for (const outcome of [TRANSPORT_OUTCOME.TIMEOUT, TRANSPORT_OUTCOME.CANCELLED]) {
    const cases = [
      [TRANSPORT_DISPATCH_STATE.NOT_SENT, EXECUTION_STATUS.BLOCKED],
      [TRANSPORT_DISPATCH_STATE.SENT, EXECUTION_STATUS.AMBIGUOUS],
      [TRANSPORT_DISPATCH_STATE.POSSIBLY_SENT, EXECUTION_STATUS.AMBIGUOUS],
      [TRANSPORT_DISPATCH_STATE.UNKNOWN, EXECUTION_STATUS.AMBIGUOUS],
    ];
    for (const [dispatchState, expectedStatus] of cases) {
      const result = validator.validate({
        transportObservation: {
          dispatchState,
          outcome,
          framingStatus: FRAMING_STATUS.UNKNOWN,
        },
      });

      assert.equal(result.executionStatus, expectedStatus, `${outcome}/${dispatchState}`);
      if (expectedStatus === EXECUTION_STATUS.BLOCKED) {
        assert.ok(result.reasonCodes.includes(
          RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED,
        ));
        assert.equal(result.businessResult, null);
      } else {
        assert.equal(result.businessResult, BUSINESS_RESULT.INDETERMINATE);
      }
    }
  }
});

test('unknown outcome with possible dispatch is never classified BLOCKED', () => {
  const validator = createValidator();
  const dispatchStates = [
    TRANSPORT_DISPATCH_STATE.SENT,
    TRANSPORT_DISPATCH_STATE.POSSIBLY_SENT,
    TRANSPORT_DISPATCH_STATE.UNKNOWN,
  ];

  for (const dispatchState of dispatchStates) {
    const result = validator.validate({
      transportObservation: {
        dispatchState,
        outcome: TRANSPORT_OUTCOME.UNKNOWN,
        framingStatus: FRAMING_STATUS.UNKNOWN,
      },
    });
    assert.equal(result.executionStatus, EXECUTION_STATUS.AMBIGUOUS, dispatchState);
  }

  const noSend = validator.validate({
    transportObservation: {
      dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
      outcome: TRANSPORT_OUTCOME.UNKNOWN,
      framingStatus: FRAMING_STATUS.UNKNOWN,
    },
  });
  assert.equal(noSend.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.ok(noSend.reasonCodes.includes(RESPONSE_VALIDATION_CODE.REQUEST_NOT_DISPATCHED));

  const absentObservation = validator.validate({});
  assert.equal(absentObservation.executionStatus, EXECUTION_STATUS.AMBIGUOUS);
});

test('invalid transport states and observations cannot prove NOT_SENT', () => {
  const validator = createValidator();
  const invalidObservations = [
    {
      dispatchState: 'POSSIBLY_SENT_INVALID',
      outcome: TRANSPORT_OUTCOME.TIMEOUT,
      framingStatus: FRAMING_STATUS.UNKNOWN,
    },
    {
      dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
      outcome: TRANSPORT_OUTCOME.TIMEOUT,
      framingStatus: FRAMING_STATUS.UNKNOWN,
      receivedByteCount: -1,
    },
    {
      dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
      outcome: 'TIMEOUT_INVALID',
      framingStatus: FRAMING_STATUS.UNKNOWN,
    },
    {
      dispatchState: TRANSPORT_DISPATCH_STATE.POSSIBLY_SENT,
      outcome: TRANSPORT_OUTCOME.NOT_ATTEMPTED,
      framingStatus: FRAMING_STATUS.UNKNOWN,
    },
    {
      dispatchState: TRANSPORT_DISPATCH_STATE.NOT_SENT,
      outcome: TRANSPORT_OUTCOME.RESPONSE_RECEIVED,
      httpStatus: 200,
      framingStatus: FRAMING_STATUS.COMPLETE,
    },
    {
      dispatchState: TRANSPORT_DISPATCH_STATE.SENT,
      outcome: TRANSPORT_OUTCOME.NOT_ATTEMPTED,
      framingStatus: FRAMING_STATUS.UNKNOWN,
    },
  ];

  for (const transportObservation of invalidObservations) {
    const result = validator.validate({ transportObservation });
    assert.equal(result.executionStatus, EXECUTION_STATUS.AMBIGUOUS);
    assert.ok(result.stages.transport.reasonCodes.includes(
      RESPONSE_VALIDATION_CODE.TRANSPORT_OBSERVATION_INVALID,
    ));
  }
});

test('a reported delivery guarantee and matching count do not prove exhaustiveness', () => {
  const result = ExhaustivenessValidator({
    structureStatus: VALIDATION_STAGE_STATUS.PASS,
    cardinalityStatus: VALIDATION_STAGE_STATUS.PASS,
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
    observedCoverage: OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT,
    truncationStatus: TRUNCATION_STATUS.NOT_DETECTED,
  });

  assert.equal(result.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.ok(result.reasonCodes.includes(RESPONSE_VALIDATION_CODE.API_DELIVERY_REPORTED_ONLY));
  assert.ok(result.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.CARDINALITY_MATCH_NOT_EXHAUSTIVENESS,
  ));
  assert.ok(result.reasonCodes.includes(RESPONSE_VALIDATION_CODE.SOURCE_VISIBILITY_UNVERIFIED));
});

test('caller-supplied partiality and delivery claims cannot unlock the orchestrator', () => {
  const result = createValidator().validate({
    transportObservation: receivedResponse(),
    bodyBytes: Buffer.from('[]', 'utf8'),
    observedCoverage: OBSERVED_COVERAGE.PARTIAL,
    apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED,
  });

  assert.equal(result.stages.structure.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(result.stages.cardinality.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(result.stages.exhaustiveness.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED);
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.INCOMPLETE);
  assert.notEqual(result.executionStatus, EXECUTION_STATUS.SUCCESS_LIMITED);
});

test('malformed exhaustiveness evidence is explicitly marked UNKNOWN', () => {
  const result = ExhaustivenessValidator(null);

  assert.equal(result.status, VALIDATION_STAGE_STATUS.UNKNOWN);
  assert.ok(result.reasonCodes.includes(
    RESPONSE_VALIDATION_CODE.EXHAUSTIVENESS_EVIDENCE_INVALID,
  ));
});

test('parsed JSON and body bytes are not returned in validation results', () => {
  const body = '{"private_fixture":"do-not-return"}';
  const result = createValidator().validate({
    transportObservation: receivedResponse(),
    bodyBytes: Buffer.from(body, 'utf8'),
  });

  assert.equal(Object.hasOwn(result, 'bodyBytes'), false);
  assert.equal(Object.hasOwn(result, 'parsedValue'), false);
  assert.equal(JSON.stringify(result).includes(body), false);
  assert.equal(JSON.stringify(result).includes('do-not-return'), false);
  assert.equal(result.executionStatus, EXECUTION_STATUS.BLOCKED);
});
