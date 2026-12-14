'use strict';

const { types } = require('node:util');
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
  readSliceDescriptor,
  validateOutcomeClassification,
} = require('./contracts');
const {
  createClosedRunCandidate,
  isSliceDeclared,
  timestampOrNow,
  validateOutcomeForEntity,
} = require('./ledger-invariants');
const { buildRedactedExport } = require('./ledger-export');
const { createManifestDigest } = require('./fingerprints');
const {
  classifyManifestVersion,
} = require('./manifest');
const {
  createManifestValidator,
  isManifestValidator,
} = require('./manifest-validator');
const { ResponseValidator } = require('./response-validator');
const {
  createDependencyStateReader,
  createStateManager,
} = require('./state-manager');
const { createDependencyManager } = require('./dependency-manager');

const FINGERPRINT_PATTERN = /^nexa-query-fingerprint:v\d+:sha256:[a-f0-9]{64}$/;
const MANIFEST_DIGEST_PATTERN = /^nexa-manifest-digest:v\d+:sha256:[a-f0-9]{64}$/;
const FORBIDDEN_MANIFEST_KEYS = new Set([
  'sql',
  'sqltext',
  'query',
  'querytext',
  'request',
  'requestbody',
  'responsebody',
  'rawresponse',
  'rawerror',
  'sqlerror',
  'secret',
  'token',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (types.isProxy(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== 'object' || ancestors.has(value)) {
    throw new TypeError('Manifest snapshot must contain acyclic JSON data');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError('Manifest arrays must be plain arrays');
      }
      const clone = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          throw new TypeError('Manifest arrays must not contain holes or accessors');
        }
        clone.push(cloneJson(descriptor.value, ancestors));
      }
      if (Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError('Manifest arrays must not contain extra properties');
      }
      return clone;
    }

    if (!isPlainObject(value)) {
      throw new TypeError('Manifest objects must be plain objects');
    }
    const clone = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') {
        throw new TypeError('Manifest objects must not contain symbol keys');
      }
      if (['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new TypeError('Manifest objects must not contain dangerous keys');
      }
      if (FORBIDDEN_MANIFEST_KEYS.has(key.toLowerCase())) {
        throw new TypeError(`Manifest contains a forbidden field: ${key}`);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        throw new TypeError('Manifest objects must contain enumerable data properties only');
      }
      clone[key] = cloneJson(descriptor.value, ancestors);
    }
    return clone;
  } finally {
    ancestors.delete(value);
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function assertFingerprint(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !FINGERPRINT_PATTERN.test(value)) {
    throw new TypeError(`${fieldName} must be a supported fingerprint string`);
  }
  return value;
}

function assertAllowedKeys(value, allowedKeys, fieldName) {
  if (!isPlainObject(value)) {
    throw new TypeError(`${fieldName} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      throw new TypeError(`${fieldName} contains unsupported field: ${key}`);
    }
  }
}

function readRuntimeInput(input) {
  if (!isPlainObject(input)) {
    throw new TypeError('Audit runtime input must be a plain object');
  }

  const allowedKeys = ['manifestJson', 'createdAt'];
  const keys = Reflect.ownKeys(input);
  if (keys.some((key) => typeof key !== 'string' || !allowedKeys.includes(key))) {
    throw new TypeError('Audit runtime input contains unsupported fields');
  }
  if (!keys.includes('manifestJson')) {
    throw new TypeError('Audit runtime input requires manifestJson');
  }

  const values = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError('Audit runtime input must contain enumerable data properties only');
    }
    values[key] = descriptor.value;
  }
  if (typeof values.manifestJson !== 'string') {
    throw new TypeError('manifestJson must be JSON text');
  }
  return values;
}

function readJsonStringEnd(source, start) {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
    } else if (source[index] === '"') {
      return index + 1;
    } else {
      index += 1;
    }
  }
  throw new SyntaxError('Manifest JSON contains an unterminated string');
}

function assertNoDuplicateJsonKeys(source) {
  const containers = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '"') {
      const end = readJsonStringEnd(source, index);
      const container = containers[containers.length - 1];
      if (container && container.type === 'object' && container.expectingKey) {
        const key = JSON.parse(source.slice(index, end));
        if (container.keys.has(key)) {
          throw new TypeError('manifestJson must not contain duplicate object keys');
        }
        container.keys.add(key);
        container.expectingKey = false;
      }
      index = end;
    } else if (character === '{') {
      containers.push({ type: 'object', expectingKey: true, keys: new Set() });
      index += 1;
    } else if (character === '[') {
      containers.push({ type: 'array' });
      index += 1;
    } else if (character === '}' || character === ']') {
      containers.pop();
      index += 1;
    } else if (character === ',') {
      const container = containers[containers.length - 1];
      if (container && container.type === 'object') {
        container.expectingKey = true;
      }
      index += 1;
    } else if (character === ':') {
      const container = containers[containers.length - 1];
      if (container && container.type === 'object') {
        container.expectingKey = false;
      }
      index += 1;
    } else {
      index += 1;
    }
  }
}

function cloneSnapshotValue(value) {
  if (Array.isArray(value)) {
    return value.map(cloneSnapshotValue);
  }
  if (isPlainObject(value)) {
    const clone = {};
    for (const [key, child] of Object.entries(value)) {
      clone[key] = cloneSnapshotValue(child);
    }
    return clone;
  }
  return value;
}

function cloneLedgerStateValue(value, seen = new Map()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return value;
  }
  if (typeof value === 'function') {
    throw new TypeError('Ledger state cannot contain functions');
  }
  if (seen.has(value)) {
    return seen.get(value);
  }

  let clone;
  if (value instanceof Map) {
    if (Object.getPrototypeOf(value) !== Map.prototype) {
      throw new TypeError('Ledger state maps must use the built-in Map prototype');
    }
    clone = new Map();
    seen.set(value, clone);
    for (const [key, entry] of value) {
      clone.set(
        cloneLedgerStateValue(key, seen),
        cloneLedgerStateValue(entry, seen),
      );
    }
  } else if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      throw new TypeError('Ledger state arrays must be plain arrays');
    }
    clone = [];
    seen.set(value, clone);
  } else {
    if (!isPlainObject(value)) {
      throw new TypeError('Ledger state objects must be plain objects');
    }
    clone = Object.create(Object.getPrototypeOf(value));
    seen.set(value, clone);
  }

  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError('Ledger state must contain data properties only');
    }
    Object.defineProperty(clone, key, {
      ...descriptor,
      value: cloneLedgerStateValue(descriptor.value, seen),
    });
  }

  if (Array.isArray(value)) {
    Object.defineProperty(
      clone,
      'length',
      Object.getOwnPropertyDescriptor(value, 'length'),
    );
  }
  if (Object.isFrozen(value)) {
    Object.freeze(clone);
  } else if (Object.isSealed(value)) {
    Object.seal(clone);
  } else if (!Object.isExtensible(value)) {
    Object.preventExtensions(clone);
  }
  return clone;
}

function createAuditLedger(manifestValidator, manifestValidation) {
  let ledgerState = {
    runs: new Map(),
    nextRunNumber: 1,
  };

  function getInternalRun(runId) {
    const run = ledgerState.runs.get(runId);
    if (!run) {
      throw new RangeError('Unknown run ID');
    }
    return run;
  }

  function assertOpen(run) {
    if (run.status !== RUN_STATUS.OPEN) {
      throw new Error('Run is closed');
    }
  }

  function findBlock(run, blockId) {
    const block = run.blocks.get(blockId);
    if (!block) {
      throw new RangeError('Unknown block ID for this manifest');
    }
    return block;
  }

  function createRun(input = {}) {
    assertAllowedKeys(
      input,
      ['blockFingerprints', 'createdAt', 'manifestDigest'],
      'createRun input',
    );
    const sourceState = ledgerState;
    if (!isManifestValidator(manifestValidator)
      || !manifestValidator.isValidatedManifestResult(manifestValidation)) {
      throw new TypeError('Manifest validation result is not authentic');
    }
    const manifestIdentity = manifestValidator.getManifestIdentity(manifestValidation);
    const manifest = manifestValidation.manifest;
    if (!isPlainObject(manifest) || typeof manifest.version !== 'string'
      || !Array.isArray(manifest.blocks)) {
      throw new TypeError('Authenticated manifest must contain a supported version and block list');
    }
    const manifestClassification = classifyManifestVersion(manifest.version);
    if (typeof input.manifestDigest !== 'string'
      || !MANIFEST_DIGEST_PATTERN.test(input.manifestDigest)) {
      throw new TypeError('manifestDigest must be a supported digest string');
    }
    const manifestDigest = createManifestDigest(manifest);
    if (!manifestIdentity
      || manifestIdentity.manifestVersion !== manifest.version
      || manifestIdentity.manifestClassification !== manifestClassification
      || manifestIdentity.manifestDigest !== manifestDigest
      || input.manifestDigest !== manifestDigest) {
      throw new TypeError('Manifest identity and digest do not match the authenticated manifest');
    }
    const manifestSnapshot = manifest;
    const blockIds = new Set();
    const blockFingerprints = input.blockFingerprints === undefined ? {} : input.blockFingerprints;
    if (!isPlainObject(blockFingerprints)) {
      throw new TypeError('blockFingerprints must be an object');
    }
    for (const blockId of Object.keys(blockFingerprints)) {
      if (!manifestSnapshot.blocks.some((block) => block.id === blockId)) {
        throw new TypeError('Fingerprint references an unknown manifest block');
      }
      if (assertFingerprint(blockFingerprints[blockId], `blockFingerprints.${blockId}`) !== null) {
        throw new TypeError('Manifest does not authorize block fingerprints');
      }
    }

    const createdAt = timestampOrNow(input.createdAt, 'createdAt');
    const runId = `run-${sourceState.nextRunNumber}`;
    const blocks = new Map();
    for (const definition of manifestSnapshot.blocks) {
      if (!isPlainObject(definition)
        || typeof definition.id !== 'string'
        || !/^[A-Z][A-Z0-9]{0,15}$/.test(definition.id)
        || !Array.isArray(definition.dependencies)
        || definition.dependencies.some((dependency) => (
          typeof dependency !== 'string' || !/^[A-Z][A-Z0-9]{0,15}$/.test(dependency)
        ))
        || (definition.blockVersion !== undefined
          && (typeof definition.blockVersion !== 'string'
            || !/^\d+\.\d+\.\d+$/.test(definition.blockVersion)))
        || (definition.definitionRevision !== undefined
          && (!Number.isInteger(definition.definitionRevision)
            || definition.definitionRevision < 1))
        || (definition.scopeActivation !== undefined
          && !['IN_SCOPE', 'EXCLUDED_BY_SCOPE'].includes(definition.scopeActivation))
        || blockIds.has(definition.id)) {
        throw new TypeError('Manifest contains an invalid or duplicate block definition');
      }
      blockIds.add(definition.id);

      const excluded = definition.scopeActivation === 'EXCLUDED_BY_SCOPE';
      const excludedClassification = excluded
        ? validateOutcomeClassification({
          executionStatus: EXECUTION_STATUS.EXCLUDED_BY_SCOPE,
          businessResult: BUSINESS_RESULT.NOT_APPLICABLE,
          notApplicableReason: NOT_APPLICABLE_REASON.EXCLUDED_BY_SCOPE,
        })
        : null;
      blocks.set(definition.id, {
        blockId: definition.id,
        blockVersion: definition.blockVersion === undefined ? null : definition.blockVersion,
        definitionRevision: definition.definitionRevision === undefined
          ? null
          : definition.definitionRevision,
        dependencies: [...definition.dependencies],
        fingerprint: null,
        lifecycleStatus: excluded ? LIFECYCLE_STATUS.FINALIZED : LIFECYCLE_STATUS.PLANNED,
        executionStatus: excludedClassification ? excludedClassification.executionStatus : null,
        businessResult: excludedClassification ? excludedClassification.businessResult : null,
        notApplicableReason: excludedClassification
          ? excludedClassification.notApplicableReason
          : null,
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
        createdAt,
        startedAt: null,
        finishedAt: excluded ? createdAt : null,
        slices: new Map(),
        excluded,
      });
    }

    const run = {
      runId,
      manifestVersion: manifestSnapshot.version,
      manifestClassification,
      manifestDigest,
      manifestSnapshot,
      status: RUN_STATUS.OPEN,
      temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
      createdAt,
      closedAt: null,
      blocks,
    };
    const candidateRuns = cloneLedgerStateValue(sourceState.runs);
    if (candidateRuns.has(runId)) {
      throw new Error('Run ID already exists');
    }
    candidateRuns.set(runId, run);
    const candidateState = {
      runs: candidateRuns,
      nextRunNumber: sourceState.nextRunNumber + 1,
    };
    const runSnapshot = createRunSnapshot(run);

    ledgerState = candidateState;
    return runSnapshot;
  }

  function addSlice(runId, blockId, descriptorInput, options = {}) {
    const run = getInternalRun(runId);
    assertOpen(run);
    assertAllowedKeys(options, ['fingerprint', 'createdAt'], 'addSlice options');
    const block = findBlock(run, blockId);
    if (block.excluded || block.lifecycleStatus !== LIFECYCLE_STATUS.PLANNED) {
      throw new Error('Slices can only be added to an in-scope planned block');
    }

    const descriptor = readSliceDescriptor(descriptorInput);
    if (descriptor.blockId !== blockId) {
      throw new TypeError('Slice block ID does not match its parent block');
    }
    const blockDefinition = run.manifestSnapshot.blocks.find(
      (definition) => definition.id === blockId,
    );
    if (!isSliceDeclared(blockDefinition, descriptor)) {
      throw new Error('Slice is not declared by the manifest');
    }
    if (block.slices.has(descriptor.sliceId)) {
      throw new Error('Duplicate slice ID');
    }
    const fingerprint = assertFingerprint(options.fingerprint, 'slice fingerprint');
    if (fingerprint !== null) {
      throw new TypeError('Manifest does not authorize slice fingerprints');
    }
    const createdAt = timestampOrNow(options.createdAt, 'slice.createdAt');
    const slice = {
      sliceId: descriptor.sliceId,
      identityVersion: descriptor.identityVersion === undefined ? null : descriptor.identityVersion,
      blockId,
      scopeKey: descriptor.scopeKey,
      provenance: descriptor.provenance,
      logicalCoverage: descriptor.coverage === 'UNKNOWN'
        ? LOGICAL_COVERAGE.UNKNOWN
        : LOGICAL_COVERAGE.DECLARED,
      observedCoverage: OBSERVED_COVERAGE.NOT_OBSERVED,
      apiDeliveryGuarantee: API_DELIVERY_GUARANTEE.UNKNOWN,
      temporalConsistency: TEMPORAL_CONSISTENCY.NO_SHARED_SNAPSHOT_GUARANTEE,
      fingerprint,
      lifecycleStatus: LIFECYCLE_STATUS.PLANNED,
      executionStatus: null,
      businessResult: null,
      notApplicableReason: null,
      blockingReasonCodes: [],
      limitationCodes: [],
      inconsistencyCodes: [],
      errorCategory: null,
      observations: [],
      resultAbsenceReason: REASON_CODE.NOT_STARTED,
      createdAt,
      startedAt: null,
      finishedAt: null,
    };
    block.slices.set(slice.sliceId, slice);
    return getRun(runId);
  }

  function startBlock(runId, blockId, startedAt) {
    const run = getInternalRun(runId);
    assertOpen(run);
    const block = findBlock(run, blockId);
    if (block.excluded || block.lifecycleStatus !== LIFECYCLE_STATUS.PLANNED) {
      throw new Error('Block cannot transition to RUNNING');
    }
    const timestamp = timestampOrNow(startedAt, 'block.startedAt');
    if (Date.parse(timestamp) < Date.parse(block.createdAt)) {
      throw new TypeError('block.startedAt cannot precede createdAt');
    }
    block.lifecycleStatus = LIFECYCLE_STATUS.RUNNING;
    block.startedAt = timestamp;
    block.resultAbsenceReason = null;
    return getRun(runId);
  }

  function startSlice(runId, blockId, sliceId, startedAt) {
    const run = getInternalRun(runId);
    assertOpen(run);
    const block = findBlock(run, blockId);
    const slice = block.slices.get(sliceId);
    if (!slice) {
      throw new RangeError('Unknown slice ID for this block');
    }
    if (block.excluded || block.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED
      || slice.lifecycleStatus !== LIFECYCLE_STATUS.PLANNED) {
      throw new Error('Slice cannot transition to RUNNING');
    }
    const timestamp = timestampOrNow(startedAt, 'slice.startedAt');
    if (Date.parse(timestamp) < Date.parse(slice.createdAt)
      || (block.startedAt && Date.parse(timestamp) < Date.parse(block.startedAt))) {
      throw new TypeError('slice.startedAt cannot precede its creation or parent block start');
    }
    if (block.lifecycleStatus === LIFECYCLE_STATUS.PLANNED) {
      block.lifecycleStatus = LIFECYCLE_STATUS.RUNNING;
      block.startedAt = timestamp;
      block.resultAbsenceReason = null;
    }
    slice.lifecycleStatus = LIFECYCLE_STATUS.RUNNING;
    slice.startedAt = timestamp;
    slice.resultAbsenceReason = null;
    return getRun(runId);
  }

  function applyOutcome(entity, outcomeInput, entityKind, excluded = false) {
    const outcome = validateOutcomeForEntity(entity, outcomeInput, entityKind, excluded);

    entity.lifecycleStatus = LIFECYCLE_STATUS.FINALIZED;
    entity.executionStatus = outcome.executionStatus;
    entity.businessResult = outcome.businessResult;
    entity.notApplicableReason = outcome.notApplicableReason;
    entity.observations = outcome.observations;
    entity.observedCoverage = outcome.observedCoverage;
    entity.apiDeliveryGuarantee = outcome.apiDeliveryGuarantee;
    entity.temporalConsistency = outcome.temporalConsistency;
    entity.blockingReasonCodes = outcome.blockingReasonCodes;
    entity.limitationCodes = outcome.limitationCodes;
    entity.inconsistencyCodes = outcome.inconsistencyCodes;
    entity.errorCategory = outcome.errorCategory;
    entity.finishedAt = outcome.finishedAt;
    entity.resultAbsenceReason = outcome.executionStatus === EXECUTION_STATUS.BLOCKED
      ? outcome.blockingReasonCodes[0]
      : outcome.executionStatus === EXECUTION_STATUS.ERROR
        ? REASON_CODE.TECHNICAL_ERROR
        : outcome.executionStatus === EXECUTION_STATUS.AMBIGUOUS
          ? REASON_CODE.DELIVERY_AMBIGUOUS
          : null;
  }

  function recordSliceOutcome(runId, blockId, sliceId, outcome) {
    const run = getInternalRun(runId);
    assertOpen(run);
    const block = findBlock(run, blockId);
    const slice = block.slices.get(sliceId);
    if (!slice) {
      throw new RangeError('Unknown slice ID for this block');
    }
    if (block.excluded || block.lifecycleStatus === LIFECYCLE_STATUS.FINALIZED) {
      throw new Error('Slice outcome cannot be recorded for this block');
    }
    applyOutcome(slice, outcome, 'slice');
    return getRun(runId);
  }

  function recordBlockOutcome(runId, blockId, outcome) {
    const run = getInternalRun(runId);
    assertOpen(run);
    const block = findBlock(run, blockId);
    if (block.excluded) {
      throw new Error('Excluded blocks cannot receive another outcome');
    }
    if ([...block.slices.values()].some((slice) => (
      slice.lifecycleStatus !== LIFECYCLE_STATUS.FINALIZED
    ))) {
      throw new Error('Block outcome cannot precede finalization of all registered slices');
    }
    applyOutcome(block, outcome, 'block');
    return getRun(runId);
  }

  function closeRun(runId, closedAt) {
    const run = getInternalRun(runId);
    assertOpen(run);
    for (const block of run.blocks.values()) {
      if (block.lifecycleStatus === LIFECYCLE_STATUS.RUNNING
        || [...block.slices.values()].some((slice) => (
          slice.lifecycleStatus === LIFECYCLE_STATUS.RUNNING
        ))) {
        throw new Error('Run cannot close while a block or slice is RUNNING');
      }
    }
    const closedRun = createClosedRunCandidate(run, closedAt);
    const closedSnapshot = createRunSnapshot(closedRun);
    ledgerState.runs.set(runId, closedRun);
    return closedSnapshot;
  }

  function snapshotEntity(entity) {
    const { slices, ...fields } = entity;
    const clonedFields = cloneSnapshotValue(fields);
    return slices instanceof Map
      ? { ...clonedFields, slices: [...slices.values()].map(snapshotEntity) }
      : clonedFields;
  }

  function createRunSnapshot(run) {
    const snapshot = {
      runId: run.runId,
      manifestVersion: run.manifestVersion,
      manifestClassification: run.manifestClassification,
      manifestDigest: run.manifestDigest,
      manifestSnapshot: run.manifestSnapshot,
      status: run.status,
      temporalConsistency: run.temporalConsistency,
      snapshot: null,
      createdAt: run.createdAt,
      closedAt: run.closedAt,
      blocks: [...run.blocks.values()].map(snapshotEntity),
    };
    return deepFreeze(snapshot);
  }

  function getRun(runId) {
    return createRunSnapshot(getInternalRun(runId));
  }

  function exportRedacted(runId) {
    return buildRedactedExport(getInternalRun(runId));
  }

  return Object.freeze({
    createRun,
    addSlice,
    startBlock,
    startSlice,
    recordBlockOutcome,
    recordSliceOutcome,
    closeRun,
    getRun,
    exportRedacted,
  });
}

function createAuditRuntime(input) {
  const { manifestJson, createdAt } = readRuntimeInput(input);
  assertNoDuplicateJsonKeys(manifestJson);
  const manifest = JSON.parse(manifestJson);
  const manifestValidator = createManifestValidator();
  const manifestValidation = manifestValidator.validateManifest(manifest);
  if (!manifestValidator.isValidatedManifestResult(manifestValidation)) {
    const error = new Error('MANIFEST_NOT_VALIDATED');
    error.code = 'MANIFEST_NOT_VALIDATED';
    throw error;
  }
  const manifestIdentity = manifestValidator.getManifestIdentity(manifestValidation);

  const ledger = createAuditLedger(manifestValidator, manifestValidation);
  const run = ledger.createRun({
    manifestDigest: manifestIdentity.manifestDigest,
    ...(createdAt === undefined ? {} : { createdAt }),
  });
  const stateManagerReader = Object.freeze({
    getRun: (runId) => ledger.getRun(runId),
  });
  const stateManager = createStateManager({
    ledgerReader: stateManagerReader,
    manifestValidation,
    manifestValidator,
  });
  const responseValidators = new Map(
    manifestValidation.manifest.blocks.map((block) => [
      block.id,
      ResponseValidator({ manifestValidation, manifestValidator, blockId: block.id }),
    ]),
  );
  const dependencyStateReader = createDependencyStateReader(stateManager);
  const dependencyManager = createDependencyManager({
    stateManager: dependencyStateReader,
  });
  const internals = Object.freeze({
    ledger,
    stateManager,
    dependencyStateReader,
    responseValidators,
    dependencyManager,
    runId: run.runId,
  });
  const runtime = Object.create(null);

  Object.defineProperties(runtime, {
    runId: {
      enumerable: true,
      value: internals.runId,
    },
    getRunSnapshot: {
      enumerable: true,
      value: () => internals.ledger.exportRedacted(internals.runId),
    },
    exportRedacted: {
      enumerable: true,
      value: () => internals.ledger.exportRedacted(internals.runId),
    },
    evaluateBlock: {
      enumerable: true,
      value: (blockId) => {
        if (typeof blockId !== 'string' || blockId.length === 0) {
          throw new TypeError('blockId must be a non-empty string');
        }
        return internals.dependencyManager.evaluateBlock(internals.runId, blockId);
      },
    },
  });

  return Object.freeze(runtime);
}

module.exports = Object.freeze({
  createAuditRuntime,
});
