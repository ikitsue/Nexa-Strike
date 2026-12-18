'use strict';

const {
  BUSINESS_RESULT,
  EXECUTION_STATUS,
  API_DELIVERY_GUARANTEE,
  LIFECYCLE_STATUS,
  LOGICAL_COVERAGE,
  OBSERVED_COVERAGE,
  TEMPORAL_CONSISTENCY,
} = require('./contracts');
const {
  isDependencyStateReader,
  RUN_INTEGRITY_CODE,
  TRANSITION_CODE,
} = require('./state-manager');
const { VALIDATION_STATE } = require('./manifest-validator');

const DEPENDENCY_STATE = Object.freeze({
  BLOCKED: 'BLOCKED',
  INDETERMINATE: 'INDETERMINATE',
  NO_DEPENDENCIES: 'NO_DEPENDENCIES',
  EXCLUDED_BY_SCOPE: 'EXCLUDED_BY_SCOPE',
});

const DEPENDENCY_REASON = Object.freeze({
  PLANNING_NOT_AUTHORIZED: VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
  RUN_FINALIZED: 'RUN_FINALIZED',
  RUN_INTEGRITY_VIOLATIONS: 'RUN_INTEGRITY_VIOLATIONS',
  TARGET_BLOCK_UNKNOWN: 'TARGET_BLOCK_UNKNOWN',
  TARGET_BLOCK_EXCLUDED: 'TARGET_BLOCK_EXCLUDED',
  DEPENDENCY_BLOCK_UNKNOWN: 'DEPENDENCY_BLOCK_UNKNOWN',
  DEPENDENCY_GRAPH_CYCLE: 'DEPENDENCY_GRAPH_CYCLE',
  DEPENDENCY_NOT_FINALIZED: 'DEPENDENCY_NOT_FINALIZED',
  DEPENDENCY_EXECUTION_NOT_SUCCESSFUL: 'DEPENDENCY_EXECUTION_NOT_SUCCESSFUL',
  DEPENDENCY_BUSINESS_RESULT_NOT_PASS: 'DEPENDENCY_BUSINESS_RESULT_NOT_PASS',
  DEPENDENCY_LOGICAL_COVERAGE_NOT_DECLARED: 'DEPENDENCY_LOGICAL_COVERAGE_NOT_DECLARED',
  DEPENDENCY_OBSERVED_COVERAGE_INCOMPLETE: 'DEPENDENCY_OBSERVED_COVERAGE_INCOMPLETE',
  DEPENDENCY_DELIVERY_NOT_REPORTED_COMPLETE: 'DEPENDENCY_DELIVERY_NOT_REPORTED_COMPLETE',
  DEPENDENCY_TRUST_UNVERIFIED: 'DEPENDENCY_TRUST_UNVERIFIED',
  DEPENDENCY_TEMPORAL_INCONSISTENCY: 'DEPENDENCY_TEMPORAL_INCONSISTENCY',
});

const SUCCESS_EXECUTION_STATUSES = new Set([
  EXECUTION_STATUS.SUCCESS_COMPLETE,
  EXECUTION_STATUS.SUCCESS_LIMITED,
]);

function freezeResult(result) {
  for (const dependency of result.dependencies || []) {
    Object.freeze(dependency.reasonCodes);
    Object.freeze(dependency);
  }
  for (const violation of result.integrityViolations || []) {
    Object.freeze(violation);
  }
  Object.freeze(result.integrityViolations);
  Object.freeze(result.dependencies);
  Object.freeze(result.reasonCodes);
  return Object.freeze(result);
}

function integrityViolationKey(violation) {
  return [
    violation.code,
    violation.entityType,
    violation.blockId,
    violation.blockIndex,
    violation.sliceIndex,
  ].map((value) => value === undefined ? '' : String(value)).join('\u0000');
}

function createDependencyManager({ stateManager } = {}) {
  if (!isDependencyStateReader(stateManager)) {
    const error = new Error('STATE_MANAGER_NOT_VALIDATED');
    error.code = 'STATE_MANAGER_NOT_VALIDATED';
    throw error;
  }

  const blocksById = new Map(
    stateManager.getBlockDefinitions().map((block) => [block.id, block]),
  );

  function inspectRun(runId, run) {
    const snapshotViolations = run.integrityViolations;
    const reportedViolations = stateManager.getRunIntegrityViolations(runId);
    if (!Array.isArray(snapshotViolations) || !Array.isArray(reportedViolations)) {
      throw new TypeError('RUN_INTEGRITY_REPORT_INVALID');
    }

    const integrityViolations = [];
    const seenViolations = new Set();
    for (const violation of [...snapshotViolations, ...reportedViolations]) {
      if (!violation || typeof violation.code !== 'string'
        || typeof violation.entityType !== 'string') {
        throw new TypeError('RUN_INTEGRITY_REPORT_INVALID');
      }
      const key = integrityViolationKey(violation);
      if (!seenViolations.has(key)) {
        seenViolations.add(key);
        integrityViolations.push(violation);
      }
    }

    let runLifecycleStatus = null;
    let lifecycleErrorCode = null;
    try {
      runLifecycleStatus = stateManager.getRunLifecycleStatus(runId);
    } catch (error) {
      if (![TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS, RUN_INTEGRITY_CODE.RUN_STATUS_INVALID]
        .includes(error.code)) {
        throw error;
      }
      lifecycleErrorCode = error.code;
    }
    if (lifecycleErrorCode && integrityViolations.length === 0) {
      integrityViolations.push(Object.freeze({
        code: lifecycleErrorCode,
        entityType: 'RUN',
      }));
    }

    const reasonCodes = [];
    if (runLifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
      reasonCodes.push(DEPENDENCY_REASON.RUN_FINALIZED);
    }
    if (integrityViolations.length > 0) {
      reasonCodes.push(DEPENDENCY_REASON.RUN_INTEGRITY_VIOLATIONS);
    }

    return {
      runLifecycleStatus,
      integrityViolations,
      reasonCodes,
    };
  }

  function evaluateBlock(runId, blockId) {
    const planningReason = DEPENDENCY_REASON.PLANNING_NOT_AUTHORIZED;
    const definition = blocksById.get(blockId);
    if (!definition) {
      return freezeResult({
        blockId: null,
        state: DEPENDENCY_STATE.BLOCKED,
        released: false,
        reasonCodes: [planningReason, DEPENDENCY_REASON.TARGET_BLOCK_UNKNOWN],
        dependencies: [],
        runLifecycleStatus: null,
        integrityViolations: [],
      });
    }

    const run = stateManager.getDependencyRunSnapshot(runId);
    const runInspection = inspectRun(runId, run);
    const runBlocks = new Map(run.blocks.map((block) => [block.blockId, block]));
    if (!definition.inScope) {
      return freezeResult({
        blockId: definition.id,
        state: DEPENDENCY_STATE.EXCLUDED_BY_SCOPE,
        released: false,
        reasonCodes: [
          planningReason,
          ...runInspection.reasonCodes,
          DEPENDENCY_REASON.TARGET_BLOCK_EXCLUDED,
        ],
        dependencies: [],
        runLifecycleStatus: runInspection.runLifecycleStatus,
        integrityViolations: runInspection.integrityViolations,
      });
    }

    const dependencyOrder = [];
    const seen = new Set();
    const visiting = new Set();
    let graphHasUnknownReference = false;
    let graphHasCycle = false;

    function collectDependencies(currentId) {
      const current = blocksById.get(currentId);
      if (!current) {
        graphHasUnknownReference = true;
        return;
      }
      if (visiting.has(currentId)) {
        graphHasCycle = true;
        return;
      }
      visiting.add(currentId);
      for (const dependencyId of current.dependencies) {
        if (!blocksById.has(dependencyId)) {
          graphHasUnknownReference = true;
          continue;
        }
        if (!seen.has(dependencyId)) {
          seen.add(dependencyId);
          collectDependencies(dependencyId);
          dependencyOrder.push(dependencyId);
        }
      }
      visiting.delete(currentId);
    }

    collectDependencies(definition.id);

    const dependencies = [];
    const allReasons = [...runInspection.reasonCodes];
    if (graphHasUnknownReference) {
      allReasons.push(DEPENDENCY_REASON.DEPENDENCY_BLOCK_UNKNOWN);
    }
    if (graphHasCycle) {
      allReasons.push(DEPENDENCY_REASON.DEPENDENCY_GRAPH_CYCLE);
    }

    for (const dependencyId of dependencyOrder) {
      const dependency = runBlocks.get(dependencyId);
      const reasonCodes = [];
      if (!dependency) {
        reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_BLOCK_UNKNOWN);
      } else {
        if (dependency.lifecycleStatus !== LIFECYCLE_STATUS.FINALIZED) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_NOT_FINALIZED);
        }
        if (!SUCCESS_EXECUTION_STATUSES.has(dependency.executionStatus)) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL);
        }
        if (dependency.businessResult !== BUSINESS_RESULT.PASS) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_BUSINESS_RESULT_NOT_PASS);
        }
        if (dependency.logicalCoverage !== LOGICAL_COVERAGE.DECLARED) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_LOGICAL_COVERAGE_NOT_DECLARED);
        }
        if (dependency.observedCoverage !== OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_OBSERVED_COVERAGE_INCOMPLETE);
        }
        if (dependency.apiDeliveryGuarantee
          !== API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_DELIVERY_NOT_REPORTED_COMPLETE);
        } else {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_TRUST_UNVERIFIED);
        }
        if (dependency.temporalConsistency === TEMPORAL_CONSISTENCY.INCONSISTENCY_OBSERVED) {
          reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_TEMPORAL_INCONSISTENCY);
        }
        for (const slice of dependency.slices) {
          if (slice.lifecycleStatus !== LIFECYCLE_STATUS.FINALIZED) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_NOT_FINALIZED);
          }
          if (!SUCCESS_EXECUTION_STATUSES.has(slice.executionStatus)) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_EXECUTION_NOT_SUCCESSFUL);
          }
          if (slice.businessResult !== BUSINESS_RESULT.PASS) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_BUSINESS_RESULT_NOT_PASS);
          }
          if (slice.logicalCoverage !== LOGICAL_COVERAGE.DECLARED) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_LOGICAL_COVERAGE_NOT_DECLARED);
          }
          if (slice.observedCoverage !== OBSERVED_COVERAGE.MATCHED_DECLARED_EXPECTED_COUNT) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_OBSERVED_COVERAGE_INCOMPLETE);
          }
          if (slice.apiDeliveryGuarantee
            !== API_DELIVERY_GUARANTEE.DOCUMENTED_COMPLETE_REPORTED) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_DELIVERY_NOT_REPORTED_COMPLETE);
          } else {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_TRUST_UNVERIFIED);
          }
          if (slice.temporalConsistency === TEMPORAL_CONSISTENCY.INCONSISTENCY_OBSERVED) {
            reasonCodes.push(DEPENDENCY_REASON.DEPENDENCY_TEMPORAL_INCONSISTENCY);
          }
        }
      }

      const uniqueReasons = [...new Set(reasonCodes)];
      allReasons.push(...uniqueReasons);
      dependencies.push({
        blockId: dependencyId,
        relation: definition.dependencies.includes(dependencyId) ? 'DIRECT' : 'TRANSITIVE',
        executionStatus: dependency ? dependency.executionStatus : null,
        businessResult: dependency ? dependency.businessResult : null,
        lifecycleStatus: dependency ? dependency.lifecycleStatus : null,
        reasonCodes: uniqueReasons,
      });
    }

    const uniqueReasons = [...new Set([planningReason, ...allReasons])];
    const dependencyReasons = uniqueReasons.filter((code) => code !== planningReason);
    let state = DEPENDENCY_STATE.NO_DEPENDENCIES;
    if (dependencyReasons.some((code) => code !== DEPENDENCY_REASON.DEPENDENCY_TRUST_UNVERIFIED)) {
      state = DEPENDENCY_STATE.BLOCKED;
    } else if (dependencyReasons.length > 0) {
      state = DEPENDENCY_STATE.INDETERMINATE;
    }

    return freezeResult({
      blockId: definition.id,
      state,
      released: false,
      reasonCodes: uniqueReasons,
      dependencies,
      runLifecycleStatus: runInspection.runLifecycleStatus,
      integrityViolations: runInspection.integrityViolations,
    });
  }

  return Object.freeze({ evaluateBlock });
}

module.exports = Object.freeze({
  DEPENDENCY_STATE,
  DEPENDENCY_REASON,
  createDependencyManager,
});
