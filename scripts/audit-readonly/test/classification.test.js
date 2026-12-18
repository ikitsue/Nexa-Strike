'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  BUSINESS_RESULT,
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  NOT_APPLICABLE_REASON,
  validateOutcomeClassification,
} = require('../contracts');

function classify(executionStatus, businessResult, notApplicableReason) {
  return validateOutcomeClassification({
    executionStatus,
    businessResult,
    notApplicableReason,
  });
}

test('all execution and business result values match the shared contracts', () => {
  assert.deepEqual(Object.values(EXECUTION_STATUS), [
    'SUCCESS_COMPLETE',
    'SUCCESS_LIMITED',
    'INCOMPLETE',
    'BLOCKED',
    'ERROR',
    'AMBIGUOUS',
    'EXCLUDED_BY_SCOPE',
  ]);
  assert.deepEqual(Object.values(BUSINESS_RESULT), [
    'PASS',
    'FAIL',
    'INDETERMINATE',
    'NOT_APPLICABLE',
  ]);
});

test('complete execution can record FAIL without becoming ERROR', () => {
  const result = classify(EXECUTION_STATUS.SUCCESS_COMPLETE, BUSINESS_RESULT.FAIL);

  assert.equal(result.executionStatus, EXECUTION_STATUS.SUCCESS_COMPLETE);
  assert.equal(result.businessResult, BUSINESS_RESULT.FAIL);
  assert.equal(result.notApplicableReason, null);
});

test('SUCCESS_COMPLETE does not imply PASS', () => {
  assert.equal(
    classify(EXECUTION_STATUS.SUCCESS_COMPLETE, BUSINESS_RESULT.INDETERMINATE).businessResult,
    BUSINESS_RESULT.INDETERMINATE,
  );
  assert.equal(
    classify(EXECUTION_STATUS.SUCCESS_LIMITED, BUSINESS_RESULT.FAIL).businessResult,
    BUSINESS_RESULT.FAIL,
  );
});

test('INCOMPLETE and AMBIGUOUS require INDETERMINATE', () => {
  for (const status of [EXECUTION_STATUS.INCOMPLETE, EXECUTION_STATUS.AMBIGUOUS]) {
    assert.equal(classify(status, BUSINESS_RESULT.INDETERMINATE).businessResult, 'INDETERMINATE');
    for (const result of [
      null,
      BUSINESS_RESULT.PASS,
      BUSINESS_RESULT.FAIL,
      BUSINESS_RESULT.NOT_APPLICABLE,
    ]) {
      assert.throws(() => classify(status, result), /requires INDETERMINATE/);
    }
  }
});

test('BLOCKED cannot carry a positive, failed, or not-applicable business conclusion', () => {
  assert.equal(classify(EXECUTION_STATUS.BLOCKED, null).businessResult, null);
  assert.equal(
    classify(EXECUTION_STATUS.BLOCKED, BUSINESS_RESULT.INDETERMINATE).businessResult,
    BUSINESS_RESULT.INDETERMINATE,
  );
  for (const result of [
    BUSINESS_RESULT.PASS,
    BUSINESS_RESULT.FAIL,
    BUSINESS_RESULT.NOT_APPLICABLE,
  ]) {
    assert.throws(
      () => classify(EXECUTION_STATUS.BLOCKED, result),
      /cannot carry a definitive business result/,
    );
  }
});

test('ERROR cannot become a business FAIL or PASS', () => {
  assert.equal(classify(EXECUTION_STATUS.ERROR, null).businessResult, null);
  assert.equal(
    classify(EXECUTION_STATUS.ERROR, BUSINESS_RESULT.INDETERMINATE).businessResult,
    BUSINESS_RESULT.INDETERMINATE,
  );
  for (const result of [
    BUSINESS_RESULT.PASS,
    BUSINESS_RESULT.FAIL,
    BUSINESS_RESULT.NOT_APPLICABLE,
  ]) {
    assert.throws(
      () => classify(EXECUTION_STATUS.ERROR, result),
      /cannot carry a definitive business result/,
    );
  }
});

test('EXCLUDED_BY_SCOPE remains distinct and requires an exclusion justification', () => {
  const result = classify(
    EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
    BUSINESS_RESULT.NOT_APPLICABLE,
    NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE,
  );

  assert.equal(result.executionStatus, EXECUTION_STATUS.EXCLUDED_BY_SCOPE);
  assert.equal(result.businessResult, BUSINESS_RESULT.NOT_APPLICABLE);
  assert.equal(result.notApplicableReason, NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE);
  assert.throws(
    () => classify(EXECUTION_STATUS.EXCLUDED_BY_SCOPE, BUSINESS_RESULT.PASS),
    /requires NOT_APPLICABLE/,
  );
  assert.throws(
    () => classify(
      EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
      BUSINESS_RESULT.NOT_APPLICABLE,
      NOT_APPLICABLE_REASON.PRECONDITION_NOT_MET,
    ),
    /requires NOT_APPLICABLE/,
  );
  assert.throws(
    () => classify(
      EXECUTION_STATUS.SUCCESS_COMPLETE,
      BUSINESS_RESULT.NOT_APPLICABLE,
      NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE,
    ),
    /Exclusion reason requires EXCLUDED_BY_SCOPE/,
  );
});

test('NOT_APPLICABLE requires a recognized coded reason', () => {
  for (const status of [EXECUTION_STATUS.SUCCESS_COMPLETE, EXECUTION_STATUS.SUCCESS_LIMITED]) {
    assert.throws(
      () => classify(status, BUSINESS_RESULT.NOT_APPLICABLE),
      /requires an explicit coded reason/,
    );
    assert.equal(
      classify(status, BUSINESS_RESULT.NOT_APPLICABLE, NOT_APPLICABLE_REASON.CONTROL_NOT_RELEVANT)
        .businessResult,
      BUSINESS_RESULT.NOT_APPLICABLE,
    );
  }

  assert.throws(
    () => classify(
      EXECUTION_STATUS.SUCCESS_COMPLETE,
      BUSINESS_RESULT.PASS,
      NOT_APPLICABLE_REASON.CONTROL_NOT_RELEVANT,
    ),
    /only valid for NOT_APPLICABLE/,
  );
  assert.throws(
    () => classify(
      EXECUTION_STATUS.SUCCESS_COMPLETE,
      BUSINESS_RESULT.NOT_APPLICABLE,
      'UNRECOGNIZED_REASON',
    ),
    /Unknown NOT_APPLICABLE reason/,
  );
});

test('ledger lifecycle values are separate from execution statuses', () => {
  const lifecycleValues = Object.values(LIFECYCLE_STATUS);
  const executionValues = Object.values(EXECUTION_STATUS);

  assert.deepEqual(lifecycleValues, ['PLANNED', 'RUNNING', 'FINALIZED']);
  assert.equal(lifecycleValues.some((value) => executionValues.includes(value)), false);
});
