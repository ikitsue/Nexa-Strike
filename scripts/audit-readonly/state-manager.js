'use strict';

const { isDeepStrictEqual, types } = require('node:util');
const {
  EXECUTION_STATUS,
  LIFECYCLE_STATUS,
  RUN_STATUS,
  validateOutcomeClassification,
} = require('./contracts');
const {
  timestampOrNow,
  validateOutcomeForEntity,
} = require('./ledger-invariants');
const {
  getManifestIdentity,
  isManifestValidator,
  isValidatedManifestResult,
  VALIDATION_STATE,
} = require('./manifest-validator');

const TRANSITION_CODE = Object.freeze({
  TRANSITION_ALLOWED: 'TRANSITION_ALLOWED',
  TRANSITION_NOT_ALLOWED: 'TRANSITION_NOT_ALLOWED',
  WRITE_PORT_UNSUPPORTED: 'WRITE_PORT_UNSUPPORTED',
  PLANNING_NOT_AUTHORIZED: VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
  MANIFEST_NOT_VALIDATED: 'MANIFEST_NOT_VALIDATED',
  RUN_NOT_FOUND: 'RUN_NOT_FOUND',
  RUN_MANIFEST_MISMATCH: 'RUN_MANIFEST_MISMATCH',
  RUN_INTEGRITY_VIOLATIONS: 'RUN_INTEGRITY_VIOLATIONS',
  RUN_CLOSED: 'RUN_CLOSED',
  RUN_HAS_RUNNING_ENTITIES: 'RUN_HAS_RUNNING_ENTITIES',
  BLOCK_NOT_FOUND: 'BLOCK_NOT_FOUND',
  SLICE_NOT_FOUND: 'SLICE_NOT_FOUND',
  ENTITY_ALREADY_FINALIZED: 'ENTITY_ALREADY_FINALIZED',
  BLOCK_SLICES_NOT_FINALIZED: 'BLOCK_SLICES_NOT_FINALIZED',
  OUTCOME_INVALID: 'OUTCOME_INVALID',
});

const RUN_INTEGRITY_CODE = Object.freeze({
  RUN_STATUS_INVALID: 'RUN_STATUS_INVALID',
  RUN_CLOSED_WITH_RUNNING_ENTITY: 'RUN_CLOSED_WITH_RUNNING_ENTITY',
  ENTITY_LIFECYCLE_STATUS_INVALID: 'ENTITY_LIFECYCLE_STATUS_INVALID',
  ENTITY_STARTED_AT_REQUIRED: 'ENTITY_STARTED_AT_REQUIRED',
  PLANNED_ENTITY_HAS_STARTED_AT: 'PLANNED_ENTITY_HAS_STARTED_AT',
  ENTITY_STARTED_AT_INVALID: 'ENTITY_STARTED_AT_INVALID',
});

const STATE_MANAGERS = new WeakSet();
const DEPENDENCY_STATE_READERS = new WeakSet();

function cloneSnapshotValue(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== 'object' || types.isProxy(value) || ancestors.has(value)) {
    throw new TypeError('Ledger snapshots must contain plain acyclic data');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError('Ledger snapshot arrays must be plain arrays');
      }
      const clone = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          throw new TypeError('Ledger snapshot arrays must contain data elements only');
        }
        clone.push(cloneSnapshotValue(descriptor.value, ancestors));
      }
      if (Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError('Ledger snapshot arrays must not contain extra properties');
      }
      return clone;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Ledger snapshot objects must be plain objects');
    }
    const clone = Object.create(prototype);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string'
        || ['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new TypeError('Ledger snapshot objects contain an unsupported key');
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        throw new TypeError('Ledger snapshot objects must contain data properties only');
      }
      Object.defineProperty(clone, key, {
        configurable: true,
        enumerable: true,
        value: cloneSnapshotValue(descriptor.value, ancestors),
        writable: true,
      });
    }
    return clone;
  } finally {
    ancestors.delete(value);
  }
}

function deepFreezeSnapshot(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) {
      deepFreezeSnapshot(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function createCodedError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function sameStrings(left, right) {
  return Array.isArray(left)
    && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function isCanonicalTimestamp(value) {
  return typeof value === 'string'
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function inspectEntityIntegrity(entity, entityType, runClosed, blockId, sliceIndex) {
  const location = {
    entityType,
    ...(blockId === undefined ? {} : { blockId }),
    ...(sliceIndex === undefined ? {} : { sliceIndex }),
  };
  const violations = [];
  const knownLifecycleStatuses = Object.values(LIFECYCLE_STATUS);
  if (!entity || !knownLifecycleStatuses.includes(entity.lifecycleStatus)) {
    violations.push({
      code: RUN_INTEGRITY_CODE.ENTITY_LIFECYCLE_STATUS_INVALID,
      ...location,
    });
    return violations;
  }

  const hasStartedAt = entity.startedAt !== null && entity.startedAt !== undefined;
  if (hasStartedAt && !isCanonicalTimestamp(entity.startedAt)) {
    violations.push({
      code: RUN_INTEGRITY_CODE.ENTITY_STARTED_AT_INVALID,
      ...location,
    });
  }
  if (entity.lifecycleStatus === LIFECYCLE_STATUS.PLANNED && hasStartedAt) {
    violations.push({
      code: RUN_INTEGRITY_CODE.PLANNED_ENTITY_HAS_STARTED_AT,
      ...location,
    });
  }
  if (entity.lifecycleStatus === LIFECYCLE_STATUS.RUNNING && !hasStartedAt) {
    violations.push({
      code: RUN_INTEGRITY_CODE.ENTITY_STARTED_AT_REQUIRED,
      ...location,
    });
  }
  if (runClosed && entity.lifecycleStatus === LIFECYCLE_STATUS.RUNNING) {
    violations.push({
      code: RUN_INTEGRITY_CODE.RUN_CLOSED_WITH_RUNNING_ENTITY,
      ...location,
    });
  }
  return violations;
}

function inspectRunIntegrity(run) {
  const violations = [];
  if (!Object.values(RUN_STATUS).includes(run.status)) {
    violations.push({
      code: RUN_INTEGRITY_CODE.RUN_STATUS_INVALID,
      entityType: 'RUN',
    });
  }
  const runClosed = run.status === RUN_STATUS.CLOSED;
  for (const [blockIndex, block] of run.blocks.entries()) {
    violations.push(...inspectEntityIntegrity(
      block,
      'BLOCK',
      runClosed,
      block && block.blockId,
    ));
    for (const [sliceIndex, slice] of (block.slices || []).entries()) {
      violations.push(...inspectEntityIntegrity(
        slice,
        'SLICE',
        runClosed,
        block.blockId,
        sliceIndex,
      ));
    }
    if (block.blockId === undefined) {
      violations.push({
        code: RUN_INTEGRITY_CODE.ENTITY_LIFECYCLE_STATUS_INVALID,
        entityType: 'BLOCK',
        blockIndex,
      });
    }
  }
  return Object.freeze(violations.map((violation) => Object.freeze(violation)));
}

function makeDecision(allowed, reasonCodes, fields = {}) {
  const uniqueReasons = [...new Set(reasonCodes)];
  return Object.freeze({
    allowed,
    code: allowed
      ? TRANSITION_CODE.TRANSITION_ALLOWED
      : uniqueReasons[0] || TRANSITION_CODE.TRANSITION_NOT_ALLOWED,
    reasonCodes: Object.freeze(uniqueReasons),
    ...fields,
  });
}

function evaluateLifecycleTransition({
  currentStatus,
  nextStatus,
  executionStatus = null,
}) {
  const knownStatuses = Object.values(LIFECYCLE_STATUS);
  if (!knownStatuses.includes(currentStatus) || !knownStatuses.includes(nextStatus)) {
    return makeDecision(false, [TRANSITION_CODE.TRANSITION_NOT_ALLOWED]);
  }

  const reasons = [];
  if (nextStatus === LIFECYCLE_STATUS.RUNNING) {
    reasons.push(TRANSITION_CODE.PLANNING_NOT_AUTHORIZED);
  }
  if (currentStatus === LIFECYCLE_STATUS.FINALIZED) {
    reasons.push(TRANSITION_CODE.ENTITY_ALREADY_FINALIZED);
  }

  if (reasons.length > 0) {
    return makeDecision(false, reasons);
  }
  if (currentStatus === LIFECYCLE_STATUS.PLANNED
    && nextStatus === LIFECYCLE_STATUS.FINALIZED
    && [EXECUTION_STATUS.BLOCKED, EXECUTION_STATUS.ERROR].includes(executionStatus)) {
    return makeDecision(true, []);
  }
  if (currentStatus === LIFECYCLE_STATUS.RUNNING
    && nextStatus === LIFECYCLE_STATUS.FINALIZED
    && Object.values(EXECUTION_STATUS).includes(executionStatus)) {
    return makeDecision(true, []);
  }

  return makeDecision(false, [TRANSITION_CODE.TRANSITION_NOT_ALLOWED]);
}

function createStateManager(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('StateManager options must be an object');
  }
  if ('transitionPort' in options) {
    throw createCodedError(TRANSITION_CODE.WRITE_PORT_UNSUPPORTED);
  }
  const {
    ledgerReader,
    manifestValidation,
    manifestValidator,
  } = options;
  const isOwnedManifestValidation = manifestValidator === undefined
    ? isValidatedManifestResult(manifestValidation)
    : isManifestValidator(manifestValidator)
      && manifestValidator.isValidatedManifestResult(manifestValidation);
  if (!isOwnedManifestValidation) {
    throw createCodedError(TRANSITION_CODE.MANIFEST_NOT_VALIDATED);
  }
  const manifestIdentity = manifestValidator === undefined
    ? getManifestIdentity(manifestValidation)
    : manifestValidator.getManifestIdentity(manifestValidation);
  if (!ledgerReader || typeof ledgerReader.getRun !== 'function') {
    throw createCodedError('LEDGER_READER_INTERFACE_INVALID');
  }
  const manifest = manifestValidation.manifest;
  const definitionsById = new Map(manifest.blocks.map((block) => [block.id, block]));

  function getRunSnapshot(runId) {
    let sourceRun;
    try {
      sourceRun = ledgerReader.getRun(runId);
    } catch (error) {
      if (error instanceof RangeError) {
        throw createCodedError(TRANSITION_CODE.RUN_NOT_FOUND);
      }
      throw error;
    }
    if (!sourceRun || typeof sourceRun !== 'object' || Array.isArray(sourceRun)
      || types.isProxy(sourceRun)) {
      throw createCodedError(TRANSITION_CODE.RUN_MANIFEST_MISMATCH);
    }
    const run = cloneSnapshotValue(sourceRun);

    if (!run
      || run.manifestVersion !== manifestValidation.manifestVersion
      || run.manifestClassification !== manifestValidation.manifestClassification
      || run.manifestDigest !== manifestIdentity.manifestDigest
      || !run.manifestSnapshot
      || run.manifestSnapshot.version !== manifest.version
      || !isDeepStrictEqual(run.manifestSnapshot, manifest)
      || !Array.isArray(run.manifestSnapshot.blocks)
      || !Array.isArray(run.blocks)
      || run.blocks.length !== definitionsById.size
      || run.manifestSnapshot.blocks.length !== definitionsById.size) {
      throw createCodedError(TRANSITION_CODE.RUN_MANIFEST_MISMATCH);
    }

    const snapshotDefinitions = new Map(
      run.manifestSnapshot.blocks.map((definition) => [definition.id, definition]),
    );
    const snapshotBlocks = new Map(run.blocks.map((block) => [block.blockId, block]));
    if (snapshotDefinitions.size !== definitionsById.size
      || snapshotBlocks.size !== definitionsById.size) {
      throw createCodedError(TRANSITION_CODE.RUN_MANIFEST_MISMATCH);
    }

    for (const [blockId, definition] of definitionsById) {
      const snapDefinition = snapshotDefinitions.get(blockId);
      const snapBlock = snapshotBlocks.get(blockId);
      if (!snapDefinition
        || !snapBlock
        || !Array.isArray(snapBlock.slices)
        || !sameStrings(snapDefinition.dependencies, definition.dependencies)
        || !sameStrings(snapBlock.dependencies, definition.dependencies)
        || snapBlock.blockVersion !== (definition.blockVersion === undefined
          ? null
          : definition.blockVersion)
        || snapBlock.definitionRevision !== (definition.definitionRevision === undefined
          ? null
          : definition.definitionRevision)
        || snapBlock.excluded !== (definition.scopeActivation === 'EXCLUDED_BY_SCOPE')) {
        throw createCodedError(TRANSITION_CODE.RUN_MANIFEST_MISMATCH);
      }
    }
    return deepFreezeSnapshot({
      ...run,
      integrityViolations: inspectRunIntegrity(run),
    });
  }

  function getRunLifecycleStatus(runId) {
    const run = getRunSnapshot(runId);
    if (run.status === RUN_STATUS.CLOSED) {
      return LIFECYCLE_STATUS.FINALIZED;
    }
    if (run.status !== RUN_STATUS.OPEN) {
      throw createCodedError(RUN_INTEGRITY_CODE.RUN_STATUS_INVALID);
    }
    if (run.integrityViolations.length > 0) {
      throw createCodedError(TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS);
    }
    const hasStartedEntity = run.blocks.some((block) => (
      block.startedAt !== null && block.startedAt !== undefined
      || block.slices.some((slice) => (
        slice.startedAt !== null && slice.startedAt !== undefined
      ))
    ));
    return hasStartedEntity ? LIFECYCLE_STATUS.RUNNING : LIFECYCLE_STATUS.PLANNED;
  }

  function getRunIntegrityViolations(runId) {
    return getRunSnapshot(runId).integrityViolations;
  }

  function getBlockLifecycleStatus(runId, blockId) {
    const run = getRunSnapshot(runId);
    const block = run.blocks.find((entry) => entry.blockId === blockId);
    if (!block) {
      throw createCodedError(TRANSITION_CODE.BLOCK_NOT_FOUND);
    }
    return block.lifecycleStatus;
  }

  function getSliceLifecycleStatus(runId, blockId, sliceId) {
    const run = getRunSnapshot(runId);
    const block = run.blocks.find((entry) => entry.blockId === blockId);
    if (!block) {
      throw createCodedError(TRANSITION_CODE.BLOCK_NOT_FOUND);
    }
    const slice = block.slices.find((entry) => entry.sliceId === sliceId);
    if (!slice) {
      throw createCodedError(TRANSITION_CODE.SLICE_NOT_FOUND);
    }
    return slice.lifecycleStatus;
  }

  function requestStartBlock(runId, blockId) {
    const currentStatus = getBlockLifecycleStatus(runId, blockId);
    const decision = evaluateLifecycleTransition({
      currentStatus,
      nextStatus: LIFECYCLE_STATUS.RUNNING,
    });
    return makeDecision(false, decision.reasonCodes.length
      ? decision.reasonCodes
      : [TRANSITION_CODE.PLANNING_NOT_AUTHORIZED], {
      currentStatus,
      nextStatus: LIFECYCLE_STATUS.RUNNING,
    });
  }

  function requestStartSlice(runId, blockId, sliceId) {
    const currentStatus = getSliceLifecycleStatus(runId, blockId, sliceId);
    const decision = evaluateLifecycleTransition({
      currentStatus,
      nextStatus: LIFECYCLE_STATUS.RUNNING,
    });
    return makeDecision(false, decision.reasonCodes.length
      ? decision.reasonCodes
      : [TRANSITION_CODE.PLANNING_NOT_AUTHORIZED], {
      currentStatus,
      nextStatus: LIFECYCLE_STATUS.RUNNING,
    });
  }

  function validateFinalization(entity, outcome, entityKind) {
    let safeOutcome;
    let classification;
    try {
      safeOutcome = cloneSnapshotValue(outcome);
      classification = validateOutcomeClassification({
        executionStatus: safeOutcome && safeOutcome.executionStatus,
        businessResult: safeOutcome && safeOutcome.businessResult,
        notApplicableReason: safeOutcome && safeOutcome.notApplicableReason,
      });
    } catch (error) {
      if (error instanceof TypeError) {
        return makeDecision(false, [TRANSITION_CODE.OUTCOME_INVALID]);
      }
      throw error;
    }

    const decision = evaluateLifecycleTransition({
      currentStatus: entity.lifecycleStatus,
      nextStatus: LIFECYCLE_STATUS.FINALIZED,
      executionStatus: classification.executionStatus,
    });
    if (!decision.allowed) {
      return decision;
    }
    if ([EXECUTION_STATUS.SUCCESS_COMPLETE, EXECUTION_STATUS.SUCCESS_LIMITED]
      .includes(classification.executionStatus)) {
      return makeDecision(false, [TRANSITION_CODE.PLANNING_NOT_AUTHORIZED], {
        currentStatus: entity.lifecycleStatus,
        nextStatus: LIFECYCLE_STATUS.FINALIZED,
      });
    }
    try {
      validateOutcomeForEntity(entity, safeOutcome, entityKind, entity.excluded === true);
    } catch (error) {
      if (error instanceof TypeError) {
        return makeDecision(false, [TRANSITION_CODE.OUTCOME_INVALID]);
      }
      throw error;
    }
    return decision;
  }

  function evaluateBlockFinalization(runId, blockId, outcome) {
    const run = getRunSnapshot(runId);
    if (run.status !== RUN_STATUS.OPEN) {
      return makeDecision(false, [TRANSITION_CODE.RUN_CLOSED]);
    }
    if (run.integrityViolations.length > 0) {
      return makeDecision(false, [TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS], {
        integrityViolations: run.integrityViolations,
      });
    }
    const block = run.blocks.find((entry) => entry.blockId === blockId);
    if (!block) {
      return makeDecision(false, [TRANSITION_CODE.BLOCK_NOT_FOUND]);
    }
    if (block.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
      return makeDecision(false, [TRANSITION_CODE.ENTITY_ALREADY_FINALIZED]);
    }
    if (block.slices.some((slice) => slice.lifecycleStatus !== LIFECYCLE_STATUS.FINALIZED)) {
      return makeDecision(false, [TRANSITION_CODE.BLOCK_SLICES_NOT_FINALIZED]);
    }

    const decision = validateFinalization(block, outcome, 'block');
    if (!decision.allowed) {
      return decision;
    }
    return makeDecision(true, [], {
      currentStatus: block.lifecycleStatus,
      nextStatus: LIFECYCLE_STATUS.FINALIZED,
    });
  }

  function evaluateSliceFinalization(runId, blockId, sliceId, outcome) {
    const run = getRunSnapshot(runId);
    if (run.status !== RUN_STATUS.OPEN) {
      return makeDecision(false, [TRANSITION_CODE.RUN_CLOSED]);
    }
    if (run.integrityViolations.length > 0) {
      return makeDecision(false, [TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS], {
        integrityViolations: run.integrityViolations,
      });
    }
    const block = run.blocks.find((entry) => entry.blockId === blockId);
    if (!block) {
      return makeDecision(false, [TRANSITION_CODE.BLOCK_NOT_FOUND]);
    }
    if (block.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
      return makeDecision(false, [TRANSITION_CODE.ENTITY_ALREADY_FINALIZED]);
    }
    const slice = block.slices.find((entry) => entry.sliceId === sliceId);
    if (!slice) {
      return makeDecision(false, [TRANSITION_CODE.SLICE_NOT_FOUND]);
    }
    if (slice.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
      return makeDecision(false, [TRANSITION_CODE.ENTITY_ALREADY_FINALIZED]);
    }

    const decision = validateFinalization(slice, outcome, 'slice');
    if (!decision.allowed) {
      return decision;
    }
    return makeDecision(true, [], {
      currentStatus: slice.lifecycleStatus,
      nextStatus: LIFECYCLE_STATUS.FINALIZED,
    });
  }

  function evaluateRunClosure(runId, closedAt) {
    const run = getRunSnapshot(runId);
    if (run.status === RUN_STATUS.CLOSED) {
      return makeDecision(false, [TRANSITION_CODE.ENTITY_ALREADY_FINALIZED]);
    }
    if (run.integrityViolations.length > 0) {
      return makeDecision(false, [TRANSITION_CODE.RUN_INTEGRITY_VIOLATIONS], {
        integrityViolations: run.integrityViolations,
      });
    }
    if (run.blocks.some((block) => (
      block.lifecycleStatus === LIFECYCLE_STATUS.RUNNING
      || block.slices.some((slice) => slice.lifecycleStatus === LIFECYCLE_STATUS.RUNNING)
    ))) {
      return makeDecision(false, [TRANSITION_CODE.RUN_HAS_RUNNING_ENTITIES]);
    }
    let normalizedClosedAt;
    try {
      normalizedClosedAt = timestampOrNow(closedAt, 'run.closedAt');
    } catch (error) {
      if (error instanceof TypeError) {
        return makeDecision(false, [TRANSITION_CODE.OUTCOME_INVALID]);
      }
      throw error;
    }
    return makeDecision(true, [], {
      lifecycleStatus: LIFECYCLE_STATUS.FINALIZED,
      closedAt: normalizedClosedAt,
    });
  }

  const manager = Object.freeze({
    getRunSnapshot,
    getRunLifecycleStatus,
    getRunIntegrityViolations,
    getBlockLifecycleStatus,
    getSliceLifecycleStatus,
    requestStartBlock,
    requestStartSlice,
    evaluateBlockFinalization,
    evaluateSliceFinalization,
    evaluateRunClosure,
    getManifestValidation: () => manifestValidation,
  });
  STATE_MANAGERS.add(manager);
  return manager;
}

function isStateManager(value) {
  return Boolean(value && STATE_MANAGERS.has(value));
}

function createDependencyStateReader(stateManager) {
  if (!isStateManager(stateManager)) {
    throw createCodedError('STATE_MANAGER_NOT_VALIDATED');
  }
  const blockDefinitions = Object.freeze(
    stateManager.getManifestValidation().manifest.blocks.map((block) => Object.freeze({
      id: block.id,
      dependencies: Object.freeze([...block.dependencies]),
      inScope: block.scopeActivation === 'IN_SCOPE',
    })),
  );
  const reader = Object.freeze({
    getBlockDefinitions: () => blockDefinitions,
    getDependencyRunSnapshot: (runId) => {
      const run = stateManager.getRunSnapshot(runId);
      return Object.freeze({
        integrityViolations: run.integrityViolations,
        blocks: Object.freeze(run.blocks.map((block) => Object.freeze({
          blockId: block.blockId,
          lifecycleStatus: block.lifecycleStatus,
          executionStatus: block.executionStatus,
          businessResult: block.businessResult,
          logicalCoverage: block.logicalCoverage,
          observedCoverage: block.observedCoverage,
          apiDeliveryGuarantee: block.apiDeliveryGuarantee,
          temporalConsistency: block.temporalConsistency,
          slices: Object.freeze(block.slices.map((slice) => Object.freeze({
            lifecycleStatus: slice.lifecycleStatus,
            executionStatus: slice.executionStatus,
            businessResult: slice.businessResult,
            logicalCoverage: slice.logicalCoverage,
            observedCoverage: slice.observedCoverage,
            apiDeliveryGuarantee: slice.apiDeliveryGuarantee,
            temporalConsistency: slice.temporalConsistency,
          }))),
        }))),
      });
    },
    getRunIntegrityViolations: (runId) => (
      stateManager.getRunIntegrityViolations(runId)
    ),
    getRunLifecycleStatus: (runId) => stateManager.getRunLifecycleStatus(runId),
  });
  DEPENDENCY_STATE_READERS.add(reader);
  return reader;
}

function isDependencyStateReader(value) {
  return Boolean(value && DEPENDENCY_STATE_READERS.has(value));
}

module.exports = Object.freeze({
  LIFECYCLE_STATUS,
  TRANSITION_CODE,
  RUN_INTEGRITY_CODE,
  evaluateLifecycleTransition,
  createStateManager,
  createDependencyStateReader,
  isDependencyStateReader,
});
