'use strict';

const { types } = require('node:util');
const {
  EXECUTION_CAPABILITY,
  SCOPE_ACTIVATION,
  SLICE_COVERAGE,
  SLICE_DISCOVERY_COMPLETENESS,
  SLICE_POLICY,
  SLICE_PROVENANCE,
  readSliceDescriptor,
} = require('./contracts');
const {
  classifyManifestVersion,
  MANIFEST,
  MANIFEST_VERSION,
} = require('./manifest');
const { createManifestDigest } = require('./fingerprints');

const VALIDATION_STATE = Object.freeze({
  STRUCTURE_VALIDATED: 'STRUCTURE_VALIDATED',
  STRUCTURE_INVALID: 'STRUCTURE_INVALID',
  RESPONSE_CONTRACT_UNDEFINED: 'RESPONSE_CONTRACT_UNDEFINED',
  PLANNING_NOT_AUTHORIZED: 'PLANNING_NOT_AUTHORIZED',
});

const ACTIVE_BLOCK_IDS = Object.freeze([
  'S01',
  'G01',
  'G02',
  'S11',
  'R01',
  'R02',
  'R03',
  'R04',
  'R05',
  'R06',
  'A01',
  'A02',
]);

const EXCLUDED_BLOCK_IDS = Object.freeze([
  'S02',
  'S03',
  'S04',
  'S05',
  'S06',
  'S07',
  'S08',
  'S09',
  'S10',
  'S12',
]);

const ALL_BLOCK_IDS = Object.freeze([
  'S01',
  'S02',
  'S03',
  'S04',
  'S05',
  'S06',
  'S07',
  'S08',
  'S09',
  'S10',
  'S11',
  'S12',
  'G01',
  'G02',
  'R01',
  'R02',
  'R03',
  'R04',
  'R05',
  'R06',
  'A01',
  'A02',
]);

const EXPECTED_DEPENDENCIES = Object.freeze({
  S01: [],
  S02: ['S01'],
  S03: ['S01'],
  S04: ['S01'],
  S05: ['S01'],
  S06: ['S01'],
  S07: ['S01'],
  S08: ['S01'],
  S09: ['S01'],
  S10: ['S01', 'S09'],
  S11: ['S01'],
  S12: ['S01', 'S07'],
  G01: ['S01'],
  G02: ['S01'],
  R01: ['G01'],
  R02: ['G01'],
  R03: ['G01'],
  R04: ['G01'],
  R05: ['G01', 'S11'],
  R06: ['G01', 'G02'],
  A01: ['G02'],
  A02: ['G02'],
});

const EXPECTED_ROW_COUNTS = Object.freeze({
  S01: 1,
  S02: 'dynamic',
  S03: 'dynamic',
  S04: 'dynamic',
  S05: 'dynamic',
  S06: 'dynamic',
  S07: 1,
  S08: 'dynamic',
  S09: 'dynamic',
  S10: 'dynamic',
  S11: 6,
  S12: 'dynamic',
  G01: 2,
  G02: 2,
  R01: 1,
  R02: 1,
  R03: 1,
  R04: 1,
  R05: 12,
  R06: 1,
  A01: 1,
  A02: 1,
});

const EXPECTED_OBJECT_IDS = Object.freeze([
  'legacy_r2_queue',
  'durable_r2_queue',
  'public_profiles',
  'auth_users',
  'image_references',
]);

const EXECUTABLE_KEYS = new Set([
  'sql',
  'sqlpath',
  'sqlfile',
  'sqltext',
  'query',
  'querypath',
  'queryfile',
  'querytext',
  'request',
  'requestpath',
  'requestbody',
  'executor',
  'execute',
  'executable',
  'canexecute',
  'hasexecutor',
  'executionpath',
  'transport',
  'endpoint',
  'url',
  'connectionstring',
]);

const BLOCK_ID_PATTERN = /^[A-Z][A-Z0-9]{0,15}$/;
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const MANIFEST_VALIDATORS = new WeakSet();
const DANGEROUS_MANIFEST_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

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

function safelyIsPlainObject(value) {
  try {
    return isPlainObject(value);
  } catch (error) {
    return false;
  }
}

function cloneJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== 'object' || ancestors.has(value)) {
    throw new TypeError('not-json-data');
  }
  if (types.isProxy(value)) {
    throw new TypeError('not-json-data');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError('not-plain-array');
      }
      const clone = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          throw new TypeError('array-accessor-or-hole');
        }
        clone.push(cloneJson(descriptor.value, ancestors));
      }
      if (Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError('array-extra-property');
      }
      return clone;
    }

    if (!isPlainObject(value)) {
      throw new TypeError('not-plain-object');
    }
    const clone = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') {
        throw new TypeError('symbol-key');
      }
      if (DANGEROUS_MANIFEST_KEYS.has(key)) {
        throw new TypeError('dangerous-key');
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        throw new TypeError('object-accessor');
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

function stableSerialize(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(',')}}`;
}

function addViolation(violations, code, path) {
  const key = `${code}\0${path}`;
  if (!violations.some((entry) => entry.key === key)) {
    violations.push({ key, code, path, severity: 'CRITICAL' });
  }
}

function validateAllowedFields(record, allowedFields, path, violations, code) {
  const allowed = new Set(allowedFields);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      addViolation(violations, code, path);
    }
  }
}

function publicViolations(violations) {
  return violations.map(({ code, path, severity }) => Object.freeze({ code, path, severity }));
}

function findExecutableFields(value, path, violations) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findExecutableFields(item, `${path}[${index}]`, violations));
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (EXECUTABLE_KEYS.has(key.toLowerCase())) {
      addViolation(violations, 'EXECUTABLE_FIELD_PRESENT', path);
    }
    findExecutableFields(child, path, violations);
  }
}

function validateExpectedOutput(block, index, violations) {
  const path = `blocks[${index}].expectedOutput`;
  const output = block.expectedOutput;
  if (!isPlainObject(output)) {
    addViolation(violations, 'OUTPUT_CONTRACT_INVALID', path);
    return;
  }
  validateAllowedFields(output, ['rowCount', 'fields'], path, violations, 'OUTPUT_FIELD_UNSUPPORTED');

  const validRowCount = output.rowCount === 'dynamic'
    || (Number.isInteger(output.rowCount) && output.rowCount > 0);
  if (!validRowCount || !Array.isArray(output.fields) || output.fields.length === 0) {
    addViolation(violations, 'OUTPUT_CONTRACT_INVALID', path);
    return;
  }
  if (output.fields.some((field) => typeof field !== 'string' || field.trim().length === 0)
    || new Set(output.fields).size !== output.fields.length) {
    addViolation(violations, 'OUTPUT_CONTRACT_INVALID', `${path}.fields`);
  }
  if (output.rowCount === 'dynamic' && !output.fields.includes('expected_row_count')) {
    addViolation(violations, 'OUTPUT_CONTRACT_INVALID', `${path}.fields`);
  }

  const expectedRowCount = EXPECTED_ROW_COUNTS[block.id];
  if (expectedRowCount !== undefined && output.rowCount !== expectedRowCount) {
    addViolation(violations, 'OUTPUT_CONTRACT_INCOMPATIBLE', `${path}.rowCount`);
  }
}

function validateKnownObjects(manifest, violations) {
  if (!Array.isArray(manifest.knownObjects)) {
    addViolation(violations, 'KNOWN_OBJECTS_INVALID', 'knownObjects');
    return new Set();
  }

  const knownIds = new Set();
  const allowedObjectFields = new Set(
    MANIFEST.knownObjects.flatMap((object) => Object.keys(object)),
  );
  allowedObjectFields.add('id');
  manifest.knownObjects.forEach((object, index) => {
    const path = `knownObjects[${index}]`;
    if (!isPlainObject(object) || typeof object.id !== 'string' || object.id.length === 0) {
      addViolation(violations, 'KNOWN_OBJECT_INVALID', path);
      return;
    }
    validateAllowedFields(
      object,
      [...allowedObjectFields],
      path,
      violations,
      'KNOWN_OBJECT_FIELD_UNSUPPORTED',
    );
    if (knownIds.has(object.id)) {
      addViolation(violations, 'KNOWN_OBJECT_ID_DUPLICATE', path);
    }
    knownIds.add(object.id);
    if (object.productionConfirmed !== false) {
      addViolation(violations, 'PRODUCTION_STATE_MUST_REMAIN_UNCONFIRMED', path);
    }
    if (object.classification !== 'LOCAL_DESIGN_AND_MIGRATION_EXPECTATION') {
      addViolation(violations, 'KNOWN_OBJECT_CLASSIFICATION_INVALID', path);
    }
    if (!Array.isArray(object.evidence)
      || object.evidence.length === 0
      || object.evidence.some((item) => typeof item !== 'string' || item.length === 0)) {
      addViolation(violations, 'KNOWN_OBJECT_EVIDENCE_INVALID', `${path}.evidence`);
    }
    if (object.expectedFacts !== undefined
      && (!Array.isArray(object.expectedFacts)
        || object.expectedFacts.length === 0
        || object.expectedFacts.some((item) => typeof item !== 'string' || item.length === 0))) {
      addViolation(violations, 'KNOWN_OBJECT_EXPECTATIONS_INVALID', `${path}.expectedFacts`);
    }
    if (object.columns !== undefined) {
      if (!Array.isArray(object.columns) || object.columns.some((column) => (
        !isPlainObject(column)
        || typeof column.qualifiedName !== 'string'
        || typeof column.typeBasis !== 'string'
      ))) {
        addViolation(violations, 'KNOWN_OBJECT_COLUMNS_INVALID', `${path}.columns`);
      } else {
        for (const column of object.columns) {
          validateAllowedFields(
            column,
            ['qualifiedName', 'typeBasis'],
            `${path}.columns`,
            violations,
            'KNOWN_OBJECT_COLUMN_FIELD_UNSUPPORTED',
          );
        }
        const names = object.columns.map((column) => column.qualifiedName);
        if (new Set(names).size !== names.length) {
          addViolation(violations, 'KNOWN_OBJECT_COLUMNS_DUPLICATE', `${path}.columns`);
        }
      }
    }
  });
  const actualIds = [...knownIds].sort();
  const expectedIds = [...EXPECTED_OBJECT_IDS].sort();
  if (actualIds.length !== expectedIds.length
    || actualIds.some((objectId, index) => objectId !== expectedIds[index])) {
    addViolation(violations, 'KNOWN_OBJECT_ID_SET_MISMATCH', 'knownObjects');
  }
  return knownIds;
}

function validatePolicySlices(policy, block, expectedProvenance, path, sliceIds, violations) {
  const validatedSlices = [];
  policy.slices.forEach((input, index) => {
    const slicePath = `${path}.slices[${index}]`;
    let descriptor;
    try {
      descriptor = readSliceDescriptor(input);
    } catch (error) {
      addViolation(violations, 'SLICE_DESCRIPTOR_INVALID', slicePath);
      return;
    }

    if (!Object.hasOwn(input, 'identityVersion')) {
      addViolation(violations, 'SLICE_IDENTITY_VERSION_REQUIRED', slicePath);
    }
    if (descriptor.blockId !== block.id) {
      addViolation(violations, 'SLICE_BLOCK_REFERENCE_MISMATCH', slicePath);
    }
    if (expectedProvenance && descriptor.provenance !== expectedProvenance) {
      addViolation(violations, 'SLICE_PROVENANCE_POLICY_MISMATCH', slicePath);
    }
    if (sliceIds.has(descriptor.sliceId)) {
      addViolation(violations, 'SLICE_ID_DUPLICATE', slicePath);
    }
    sliceIds.add(descriptor.sliceId);
    validatedSlices.push(descriptor);
  });
  return validatedSlices;
}

function validateSlicePolicy(block, index, isCurrent, sliceIds, violations) {
  const path = `blocks[${index}].slicePolicy`;
  const hasPolicy = Object.hasOwn(block, 'slicePolicy');
  const isActive = block.scopeActivation === SCOPE_ACTIVATION.IN_SCOPE;

  if (!isActive) {
    if (hasPolicy) {
      addViolation(violations, 'SLICE_POLICY_EXCLUDED_BLOCK', path);
    }
    return [];
  }
  if (!hasPolicy) {
    if (isCurrent) {
      addViolation(violations, 'SLICE_POLICY_REQUIRED', path);
    }
    return [];
  }
  if (!isPlainObject(block.slicePolicy)) {
    addViolation(violations, 'SLICE_POLICY_INVALID', path);
    return [];
  }

  const policy = block.slicePolicy;
  if (policy.kind === SLICE_POLICY.UNSEGMENTED) {
    validateAllowedFields(
      policy,
      ['kind'],
      path,
      violations,
      'SLICE_POLICY_FIELD_UNSUPPORTED',
    );
    if (Object.hasOwn(policy, 'slices')) {
      addViolation(violations, 'UNSEGMENTED_SLICES_FORBIDDEN', path);
    }
    return [];
  }

  if (policy.kind === SLICE_POLICY.FIXED) {
    validateAllowedFields(
      policy,
      ['kind', 'slices'],
      path,
      violations,
      'SLICE_POLICY_FIELD_UNSUPPORTED',
    );
    if (!Object.hasOwn(policy, 'slices') || !Array.isArray(policy.slices)) {
      addViolation(violations, 'FIXED_SLICE_LIST_REQUIRED', `${path}.slices`);
      return [];
    }
    if (policy.slices.length === 0) {
      addViolation(violations, 'FIXED_SLICE_LIST_EMPTY', `${path}.slices`);
      return [];
    }
    return validatePolicySlices(
      policy,
      block,
      SLICE_PROVENANCE.MANIFEST_FIXED,
      path,
      sliceIds,
      violations,
    );
  }

  if (policy.kind === SLICE_POLICY.DISCOVERY) {
    validateAllowedFields(
      policy,
      ['kind', 'slices', 'completeness'],
      path,
      violations,
      'SLICE_POLICY_FIELD_UNSUPPORTED',
    );
    if (!Object.hasOwn(policy, 'slices') || !Array.isArray(policy.slices)) {
      addViolation(violations, 'DISCOVERY_INVENTORY_REQUIRED', `${path}.slices`);
      return [];
    }
    if (!Object.hasOwn(policy, 'completeness')) {
      addViolation(violations, 'DISCOVERY_COMPLETENESS_REQUIRED', `${path}.completeness`);
      return [];
    }
    if (!Object.values(SLICE_DISCOVERY_COMPLETENESS).includes(policy.completeness)) {
      addViolation(violations, 'DISCOVERY_COMPLETENESS_INVALID', `${path}.completeness`);
      return [];
    }
    const expectedProvenance = policy.completeness === SLICE_DISCOVERY_COMPLETENESS.COMPLETE
      ? SLICE_PROVENANCE.DISCOVERY_COMPLETE
      : SLICE_PROVENANCE.DISCOVERY_INCOMPLETE;
    const descriptors = validatePolicySlices(
      policy,
      block,
      expectedProvenance,
      path,
      sliceIds,
      violations,
    );
    if (policy.completeness !== SLICE_DISCOVERY_COMPLETENESS.COMPLETE
      && descriptors.some((descriptor) => descriptor.coverage !== SLICE_COVERAGE.UNKNOWN)) {
      addViolation(violations, 'DISCOVERY_COVERAGE_NOT_UNKNOWN', path);
    }
    return descriptors;
  }

  addViolation(violations, 'SLICE_POLICY_KIND_INVALID', `${path}.kind`);
  return [];
}

function validateSlicePolicies(blocks, isCurrent, violations) {
  const slices = [];
  const sliceIds = new Set();
  blocks.forEach((block, index) => {
    if (!isPlainObject(block)) {
      return;
    }
    slices.push(...validateSlicePolicy(block, index, isCurrent, sliceIds, violations));
  });
  return slices;
}

function validateGraph(blocks, blocksById, violations) {
  const visiting = new Set();
  const visited = new Set();

  function visit(blockId) {
    if (visited.has(blockId)) {
      return;
    }
    if (visiting.has(blockId)) {
      addViolation(violations, 'DEPENDENCY_CYCLE', 'blocks.dependencies');
      return;
    }
    const block = blocksById.get(blockId);
    if (!block) {
      return;
    }

    visiting.add(blockId);
    if (Array.isArray(block.dependencies)) {
      for (const dependency of block.dependencies) {
        if (blocksById.has(dependency)) {
          visit(dependency);
        }
      }
    }
    visiting.delete(blockId);
    visited.add(blockId);
  }

  for (const block of blocks) {
    if (block && typeof block.id === 'string') {
      visit(block.id);
    }
  }
}

function invalidResult(violations) {
  return deepFreeze({
    valid: false,
    states: {
      structural: VALIDATION_STATE.STRUCTURE_INVALID,
      responseContract: VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED,
      planning: VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
    },
    planAuthorized: false,
    violations: publicViolations(violations),
  });
}

function createManifestValidator() {
  const validationResults = new WeakMap();

  function validateManifest(input, options = {}) {
    const violations = [];
    if (!safelyIsPlainObject(input)) {
      addViolation(violations, 'MANIFEST_NOT_OBJECT', 'manifest');
      return invalidResult(violations);
    }
    let validOptions = false;
    try {
      validOptions = safelyIsPlainObject(options)
        && Object.keys(options).length === 0;
    } catch (error) {
      validOptions = false;
    }
    if (!validOptions) {
      addViolation(violations, 'VALIDATOR_OPTIONS_INVALID', 'options');
      return invalidResult(violations);
    }

    let manifest;
    try {
      manifest = cloneJson(input);
    } catch (error) {
      addViolation(violations, 'MANIFEST_NOT_SAFE_JSON', 'manifest');
      return invalidResult(violations);
    }
    findExecutableFields(manifest, 'manifest', violations);
    validateAllowedFields(
      manifest,
      Object.keys(MANIFEST),
      'manifest',
      violations,
      'MANIFEST_FIELD_UNSUPPORTED',
    );
    if (manifest.version === undefined) {
      addViolation(violations, 'MANIFEST_VERSION_MISSING', 'version');
    }

    let versionClass = null;
    try {
      versionClass = classifyManifestVersion(manifest.version);
    } catch (error) {
      addViolation(violations, 'MANIFEST_VERSION_UNSUPPORTED', 'version');
    }
    const isCurrent = versionClass === 'CURRENT';
    const isLegacy = versionClass === 'LEGACY_READ_ONLY';

    if (manifest.productionVerified !== false) {
      addViolation(violations, 'PRODUCTION_STATE_MUST_REMAIN_UNVERIFIED', 'productionVerified');
    }
    if (!isPlainObject(manifest.localExpectationBasis)
      || manifest.localExpectationBasis.kind !== 'LOCAL_DESIGN_AND_MIGRATION_EXPECTATION'
      || manifest.localExpectationBasis.productionConfirmed !== false) {
      addViolation(violations, 'LOCAL_EXPECTATION_BASIS_INVALID', 'localExpectationBasis');
    } else {
      validateAllowedFields(
        manifest.localExpectationBasis,
        ['kind', 'productionConfirmed'],
        'localExpectationBasis',
        violations,
        'LOCAL_EXPECTATION_BASIS_FIELD_UNSUPPORTED',
      );
    }
    if (manifest.executionEnabled !== false) {
      addViolation(violations, 'MANIFEST_EXECUTION_MUST_REMAIN_DISABLED', 'executionEnabled');
    }
    if (isCurrent) {
      if (manifest.fingerprintingImplemented !== true) {
        addViolation(violations, 'FINGERPRINTING_METADATA_INVALID', 'fingerprintingImplemented');
      }
      if (stableSerialize(manifest.identityContracts)
        !== stableSerialize(MANIFEST.identityContracts)) {
        addViolation(violations, 'IDENTITY_CONTRACTS_INCOMPATIBLE', 'identityContracts');
      }
    } else if (isLegacy && manifest.fingerprintingImplemented !== undefined
      && typeof manifest.fingerprintingImplemented !== 'boolean') {
      addViolation(violations, 'FINGERPRINTING_METADATA_INVALID', 'fingerprintingImplemented');
    }

      if (!Array.isArray(manifest.blocks)) {
        addViolation(violations, 'BLOCK_LIST_INVALID', 'blocks');
        return invalidResult(violations);
      }

    const knownObjectIds = validateKnownObjects(manifest, violations);
    const blocksById = new Map();
    const blockIds = new Set();
    const allowedBlockFields = [
      ...new Set([
        ...MANIFEST.blocks.flatMap((block) => Object.keys(block)),
      ]),
    ];

    manifest.blocks.forEach((block, index) => {
      const path = `blocks[${index}]`;
      if (!isPlainObject(block)) {
        addViolation(violations, 'BLOCK_INVALID', path);
        return;
      }
      validateAllowedFields(
        block,
        allowedBlockFields,
        path,
        violations,
        'BLOCK_FIELD_UNSUPPORTED',
      );
      if (typeof block.id !== 'string' || !BLOCK_ID_PATTERN.test(block.id)) {
        addViolation(violations, 'BLOCK_ID_INVALID', `${path}.id`);
      } else if (blockIds.has(block.id)) {
        addViolation(violations, 'BLOCK_ID_DUPLICATE', `${path}.id`);
      } else {
        blockIds.add(block.id);
        blocksById.set(block.id, block);
      }

      if (!Array.isArray(block.dependencies)) {
        addViolation(violations, 'DEPENDENCIES_INVALID', `${path}.dependencies`);
      } else {
        const dependencyIds = new Set();
        for (const dependency of block.dependencies) {
          if (typeof dependency !== 'string' || !BLOCK_ID_PATTERN.test(dependency)) {
            addViolation(violations, 'DEPENDENCY_ID_INVALID', `${path}.dependencies`);
            continue;
          }
          if (dependencyIds.has(dependency)) {
            addViolation(violations, 'DEPENDENCY_DUPLICATE', `${path}.dependencies`);
          }
          dependencyIds.add(dependency);
          if (!blockIds.has(dependency)
            && !manifest.blocks.some((candidate) => candidate && candidate.id === dependency)) {
            addViolation(violations, 'DEPENDENCY_REFERENCE_UNKNOWN', `${path}.dependencies`);
          }
        }
      }

      if (block.scopeActivation !== SCOPE_ACTIVATION.IN_SCOPE
        && block.scopeActivation !== SCOPE_ACTIVATION.EXCLUDED_BY_SCOPE) {
        addViolation(violations, 'BLOCK_ACTIVATION_INVALID', `${path}.scopeActivation`);
      } else if (ACTIVE_BLOCK_IDS.includes(block.id)
        && block.scopeActivation !== SCOPE_ACTIVATION.IN_SCOPE) {
        addViolation(violations, 'BLOCK_ACTIVATION_MISMATCH', `${path}.scopeActivation`);
      } else if (EXCLUDED_BLOCK_IDS.includes(block.id)
        && block.scopeActivation !== SCOPE_ACTIVATION.EXCLUDED_BY_SCOPE) {
        addViolation(violations, 'BLOCK_ACTIVATION_MISMATCH', `${path}.scopeActivation`);
      }

      if (block.executionCapability !== EXECUTION_CAPABILITY.NONE || block.executionAllowed !== false) {
        addViolation(violations, 'BLOCK_EXECUTION_MUST_REMAIN_DISABLED', path);
      }

      if (typeof block.blockVersion !== 'string' || !VERSION_PATTERN.test(block.blockVersion)) {
        if (!isLegacy || block.blockVersion !== undefined) {
          addViolation(violations, 'BLOCK_VERSION_INVALID', `${path}.blockVersion`);
        }
      }
      if (!Number.isInteger(block.definitionRevision) || block.definitionRevision < 1) {
        if (!isLegacy || block.definitionRevision !== undefined) {
          addViolation(violations, 'BLOCK_REVISION_INVALID', `${path}.definitionRevision`);
        }
      }

      if (block.functionalScope && isPlainObject(block.functionalScope)) {
        validateAllowedFields(
          block.functionalScope,
          ['kind', 'description', 'objectRefs'],
          `${path}.functionalScope`,
          violations,
          'FUNCTIONAL_SCOPE_FIELD_UNSUPPORTED',
        );
        if (typeof block.functionalScope.kind !== 'string'
          || block.functionalScope.kind.length === 0
          || typeof block.functionalScope.description !== 'string'
          || block.functionalScope.description.length === 0
          || !Array.isArray(block.functionalScope.objectRefs)) {
          addViolation(violations, 'FUNCTIONAL_SCOPE_INVALID', `${path}.functionalScope`);
        } else {
          for (const objectRef of block.functionalScope.objectRefs) {
            if (!knownObjectIds.has(objectRef)) {
              addViolation(violations, 'OBJECT_REFERENCE_UNKNOWN', `${path}.functionalScope.objectRefs`);
            }
          }
        }
      } else {
        addViolation(violations, 'FUNCTIONAL_SCOPE_INVALID', `${path}.functionalScope`);
      }

      if (!Array.isArray(block.conclusionsAllowed)
        || block.conclusionsAllowed.length === 0
        || block.conclusionsAllowed.some((item) => typeof item !== 'string' || item.length === 0)) {
        addViolation(violations, 'BLOCK_CONCLUSIONS_INVALID', `${path}.conclusionsAllowed`);
      }
      if (!Array.isArray(block.conclusionsForbidden)
        || block.conclusionsForbidden.length === 0
        || block.conclusionsForbidden.some((item) => typeof item !== 'string' || item.length === 0)) {
        addViolation(violations, 'BLOCK_CONCLUSIONS_INVALID', `${path}.conclusionsForbidden`);
      }
      if (!Array.isArray(block.knownLimitations)
        || block.knownLimitations.length === 0
        || block.knownLimitations.some((item) => typeof item !== 'string' || item.length === 0)) {
        addViolation(violations, 'BLOCK_LIMITATIONS_INVALID', `${path}.knownLimitations`);
      }
      if (typeof block.objective !== 'string' || block.objective.length === 0
        || typeof block.businessResultKind !== 'string' || block.businessResultKind.length === 0) {
        addViolation(violations, 'BLOCK_DESCRIPTION_INVALID', path);
      }

      const informativeInputs = block.informativeInputs === undefined ? [] : block.informativeInputs;
      if (!Array.isArray(informativeInputs)) {
        addViolation(violations, 'INFORMATIVE_INPUTS_INVALID', `${path}.informativeInputs`);
      } else {
        for (const inputId of informativeInputs) {
          if (typeof inputId !== 'string' || !manifest.blocks.some((candidate) => (
            candidate && candidate.id === inputId
          ))) {
            addViolation(violations, 'INFORMATIVE_INPUT_REFERENCE_UNKNOWN', `${path}.informativeInputs`);
          }
        }
      }

      validateExpectedOutput(block, index, violations);
    });

    const actualBlockIds = [...blockIds].sort();
    if (actualBlockIds.length !== ALL_BLOCK_IDS.length
      || actualBlockIds.some((blockId, index) => blockId !== [...ALL_BLOCK_IDS].sort()[index])) {
      addViolation(violations, 'BLOCK_ID_SET_MISMATCH', 'blocks');
    }

    for (const [blockId, expectedDependencies] of Object.entries(EXPECTED_DEPENDENCIES)) {
      const block = blocksById.get(blockId);
      if (!block || !Array.isArray(block.dependencies)) {
        continue;
      }
      const actual = [...block.dependencies].sort();
      const expected = [...expectedDependencies].sort();
      if (actual.length !== expected.length
        || actual.some((dependency, index) => dependency !== expected[index])) {
        addViolation(
          violations,
          blockId === 'S11' && !actual.includes('S01')
            ? 'S11_REQUIRED_DEPENDENCY_MISSING'
            : 'DEPENDENCY_SET_INCOMPATIBLE',
          `blocks.${blockId}.dependencies`,
        );
      }
    }

    validateGraph(manifest.blocks, blocksById, violations);

    if (isCurrent) {
      const candidateForComparison = cloneJson(manifest);
      if (stableSerialize(candidateForComparison) !== stableSerialize(MANIFEST)) {
        addViolation(violations, 'CURRENT_MANIFEST_DEFINITION_INCOMPATIBLE', 'manifest');
      }
    }

    const slices = validateSlicePolicies(manifest.blocks, isCurrent, violations);
    if (violations.length > 0) {
      return invalidResult(violations);
    }

    let manifestDigest;
    try {
      manifestDigest = createManifestDigest(manifest);
    } catch (error) {
      addViolation(violations, 'MANIFEST_NOT_CANONICAL_JSON', 'manifest');
      return invalidResult(violations);
    }

    const result = deepFreeze({
      valid: true,
      states: {
        structural: VALIDATION_STATE.STRUCTURE_VALIDATED,
        responseContract: VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED,
        planning: VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
      },
      manifestVersion: manifest.version,
      manifestClassification: versionClass,
      planAuthorized: false,
      manifest: deepFreeze(manifest),
      slices: deepFreeze(slices),
      violations: [],
    });
    validationResults.set(result, Object.freeze({
      manifestVersion: result.manifestVersion,
      manifestClassification: result.manifestClassification,
      manifestDigest,
    }));
    return result;
  }

  function isValidatedManifestResult(result) {
    return Boolean(result && validationResults.has(result));
  }

  function getManifestIdentity(result) {
    return validationResults.get(result) || null;
  }

  const validator = Object.freeze({
    validateManifest,
    isValidatedManifestResult,
    getManifestIdentity,
  });
  MANIFEST_VALIDATORS.add(validator);
  return validator;
}

function isManifestValidator(value) {
  return Boolean(value && MANIFEST_VALIDATORS.has(value));
}

const DEFAULT_MANIFEST_VALIDATOR = createManifestValidator();

function validateManifest(input, options = {}) {
  return DEFAULT_MANIFEST_VALIDATOR.validateManifest(input, options);
}

function isValidatedManifestResult(result) {
  return DEFAULT_MANIFEST_VALIDATOR.isValidatedManifestResult(result);
}

function getManifestIdentity(result) {
  return DEFAULT_MANIFEST_VALIDATOR.getManifestIdentity(result);
}

function assertPlanningAuthorized(result) {
  if (!isValidatedManifestResult(result)
    || result.states.planning !== VALIDATION_STATE.PLANNING_AUTHORIZED
    || result.planAuthorized !== true) {
    const error = new Error('PLANNING_NOT_AUTHORIZED');
    error.code = VALIDATION_STATE.PLANNING_NOT_AUTHORIZED;
    throw error;
  }
  return result.manifest;
}

module.exports = Object.freeze({
  VALIDATION_STATE,
  ACTIVE_BLOCK_IDS,
  EXCLUDED_BLOCK_IDS,
  createManifestValidator,
  isManifestValidator,
  validateManifest,
  isValidatedManifestResult,
  getManifestIdentity,
  assertPlanningAuthorized,
});
