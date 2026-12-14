'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  SLICE_DISCOVERY_COMPLETENESS,
  SLICE_PROVENANCE,
  SLICE_POLICY,
  createSliceDescriptor,
} = require('../contracts');
const { MANIFEST, MANIFEST_VERSION } = require('../manifest');
const {
  assertPlanningAuthorized,
  createManifestValidator,
  getManifestIdentity,
  isValidatedManifestResult,
  VALIDATION_STATE,
  validateManifest,
} = require('../manifest-validator');

function copyManifest() {
  return JSON.parse(JSON.stringify(MANIFEST));
}

function legacyManifest() {
  const legacy = copyManifest();
  legacy.version = '1.0.0';
  legacy.fingerprintingImplemented = false;
  delete legacy.identityContracts;
  for (const block of legacy.blocks) {
    delete block.blockVersion;
    delete block.definitionRevision;
    delete block.slicePolicy;
  }
  return legacy;
}

function legacyManifestWithPolicy(slicePolicy) {
  const legacy = legacyManifest();
  legacy.blocks.find((block) => block.id === 'S01').slicePolicy = slicePolicy;
  return legacy;
}

function violationCodes(result) {
  return result.violations.map((violation) => violation.code);
}

test('current manifest passes structural validation but remains blocked for planning', () => {
  const result = validateManifest(MANIFEST);

  assert.equal(result.valid, true);
  assert.equal(result.manifestVersion, MANIFEST_VERSION);
  assert.equal(result.states.structural, VALIDATION_STATE.STRUCTURE_VALIDATED);
  assert.equal(result.states.responseContract, VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED);
  assert.equal(result.states.planning, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
  assert.equal(result.planAuthorized, false);
  assert.equal(result.slices.length, 0);
  assert.ok(result.manifest.blocks
    .filter((block) => block.scopeActivation === 'IN_SCOPE')
    .every((block) => block.slicePolicy.kind === SLICE_POLICY.UNSEGMENTED));
  assert.equal(isValidatedManifestResult(result), true);
  assert.throws(
    () => assertPlanningAuthorized(result),
    (error) => error.code === VALIDATION_STATE.PLANNING_NOT_AUTHORIZED,
  );
});

test('validation authority is private to each validator instance and bound to content/version', () => {
  const firstValidator = createManifestValidator();
  const secondValidator = createManifestValidator();
  const first = firstValidator.validateManifest(MANIFEST);
  const second = secondValidator.validateManifest(MANIFEST);
  const serializedCopy = JSON.parse(JSON.stringify(first));
  const copiedResult = { ...first };
  const fabricatedResult = { valid: true, manifest: MANIFEST, planAuthorized: true };

  assert.equal(firstValidator.isValidatedManifestResult(first), true);
  assert.equal(secondValidator.isValidatedManifestResult(first), false);
  assert.equal(firstValidator.isValidatedManifestResult(second), false);
  assert.equal(firstValidator.isValidatedManifestResult(serializedCopy), false);
  assert.equal(firstValidator.isValidatedManifestResult(copiedResult), false);
  assert.equal(firstValidator.isValidatedManifestResult(fabricatedResult), false);
  assert.equal(secondValidator.getManifestIdentity(first), null);
  assert.equal(getManifestIdentity(first), null);

  const identity = firstValidator.getManifestIdentity(first);
  assert.equal(identity.manifestVersion, MANIFEST_VERSION);
  assert.equal(identity.manifestClassification, 'CURRENT');
  assert.match(identity.manifestDigest, /^nexa-manifest-digest:v1:sha256:[a-f0-9]{64}$/);
  assert.equal(identity.manifestDigest, secondValidator.getManifestIdentity(second).manifestDigest);
});

test('fixed IDs, scope counts and local-only object expectations are enforced', () => {
  const active = MANIFEST.blocks.filter((block) => block.scopeActivation === 'IN_SCOPE');
  const excluded = MANIFEST.blocks.filter((block) => block.scopeActivation === 'EXCLUDED_BY_SCOPE');

  assert.equal(MANIFEST.blocks.length, 22);
  assert.equal(active.length, 12);
  assert.equal(excluded.length, 10);
  assert.ok(MANIFEST.blocks.every((block) => (
    block.executionCapability === 'NONE' && block.executionAllowed === false
  )));
  assert.ok(MANIFEST.knownObjects.every((object) => (
    object.productionConfirmed === false
      && object.classification === 'LOCAL_DESIGN_AND_MIGRATION_EXPECTATION'
  )));

  const changedObject = copyManifest();
  changedObject.knownObjects[0].productionConfirmed = true;
  assert.ok(violationCodes(validateManifest(changedObject))
    .includes('PRODUCTION_STATE_MUST_REMAIN_UNCONFIRMED'));
});

test('active blocks require explicit policies and excluded blocks cannot have one', () => {
  const missing = copyManifest();
  delete missing.blocks.find((block) => block.id === 'S01').slicePolicy;
  assert.ok(violationCodes(validateManifest(missing)).includes('SLICE_POLICY_REQUIRED'));

  const excluded = copyManifest();
  excluded.blocks.find((block) => block.id === 'S02').slicePolicy = {
    kind: SLICE_POLICY.UNSEGMENTED,
  };
  assert.ok(violationCodes(validateManifest(excluded)).includes('SLICE_POLICY_EXCLUDED_BLOCK'));

  const options = validateManifest(MANIFEST, { slices: [] });
  assert.equal(options.valid, false);
  assert.ok(violationCodes(options).includes('VALIDATOR_OPTIONS_INVALID'));
});

test('missing and duplicate block IDs are critical and produce no validated manifest', () => {
  const duplicate = copyManifest();
  duplicate.blocks[1].id = duplicate.blocks[0].id;
  const duplicateResult = validateManifest(duplicate);

  assert.equal(duplicateResult.valid, false);
  assert.ok(violationCodes(duplicateResult).includes('BLOCK_ID_DUPLICATE'));
  assert.ok(violationCodes(duplicateResult).includes('BLOCK_ID_SET_MISMATCH'));
  assert.equal(Object.hasOwn(duplicateResult, 'manifest'), false);

  const missing = copyManifest();
  delete missing.blocks[0].id;
  const missingResult = validateManifest(missing);
  assert.ok(violationCodes(missingResult).includes('BLOCK_ID_INVALID'));
  assert.equal(isValidatedManifestResult(missingResult), false);
  assert.throws(() => assertPlanningAuthorized(missingResult), /PLANNING_NOT_AUTHORIZED/);
});

test('unknown dependencies and dependency cycles are reported', () => {
  const unknown = copyManifest();
  unknown.blocks.find((block) => block.id === 'R01').dependencies = ['ZZZ'];
  const unknownResult = validateManifest(unknown);
  assert.ok(violationCodes(unknownResult).includes('DEPENDENCY_REFERENCE_UNKNOWN'));
  assert.ok(violationCodes(unknownResult).includes('DEPENDENCY_SET_INCOMPATIBLE'));

  const cycle = copyManifest();
  cycle.blocks.find((block) => block.id === 'S01').dependencies = ['S11'];
  const cycleResult = validateManifest(cycle);
  assert.ok(violationCodes(cycleResult).includes('DEPENDENCY_CYCLE'));
});

test('S11 must retain its declared S01 dependency', () => {
  const manifest = copyManifest();
  manifest.blocks.find((block) => block.id === 'S11').dependencies = [];
  const result = validateManifest(manifest);

  assert.ok(violationCodes(result).includes('S11_REQUIRED_DEPENDENCY_MISSING'));
});

test('scope, excluded SQL and execution capability are fail-closed', () => {
  const excludedSql = copyManifest();
  excludedSql.blocks.find((block) => block.id === 'S02').sql = 'not executable SQL';
  const sqlResult = validateManifest(excludedSql);
  assert.ok(violationCodes(sqlResult).includes('EXECUTABLE_FIELD_PRESENT'));
  assert.ok(violationCodes(sqlResult).includes('CURRENT_MANIFEST_DEFINITION_INCOMPATIBLE'));

  const excludedPath = copyManifest();
  excludedPath.blocks.find((block) => block.id === 'S02').queryPath = 'query.sql';
  assert.ok(violationCodes(validateManifest(excludedPath))
    .includes('EXECUTABLE_FIELD_PRESENT'));

  const executable = copyManifest();
  executable.blocks.find((block) => block.id === 'S01').executionAllowed = true;
  const executableResult = validateManifest(executable);
  assert.ok(violationCodes(executableResult).includes('BLOCK_EXECUTION_MUST_REMAIN_DISABLED'));

  const activation = copyManifest();
  activation.blocks.find((block) => block.id === 'S12').scopeActivation = 'IN_SCOPE';
  const activationResult = validateManifest(activation);
  assert.ok(violationCodes(activationResult).includes('BLOCK_ACTIVATION_MISMATCH'));
});

test('versions, revisions and output contract structure are checked', () => {
  const version = copyManifest();
  version.blocks.find((block) => block.id === 'S01').blockVersion = 'invalid';
  const versionResult = validateManifest(version);
  assert.ok(violationCodes(versionResult).includes('BLOCK_VERSION_INVALID'));
  assert.ok(violationCodes(versionResult).includes('CURRENT_MANIFEST_DEFINITION_INCOMPATIBLE'));

  const revision = copyManifest();
  revision.blocks.find((block) => block.id === 'S01').definitionRevision = 0;
  const revisionResult = validateManifest(revision);
  assert.ok(violationCodes(revisionResult).includes('BLOCK_REVISION_INVALID'));

  const output = copyManifest();
  output.blocks.find((block) => block.id === 'S01').expectedOutput.fields.push(
    output.blocks.find((block) => block.id === 'S01').expectedOutput.fields[0],
  );
  const outputResult = validateManifest(output);
  assert.ok(violationCodes(outputResult).includes('OUTPUT_CONTRACT_INVALID'));
  assert.ok(violationCodes(outputResult).includes('CURRENT_MANIFEST_DEFINITION_INCOMPATIBLE'));

  const changedRevision = copyManifest();
  changedRevision.blocks.find((block) => block.id === 'S01').definitionRevision += 1;
  assert.ok(violationCodes(validateManifest(changedRevision))
    .includes('CURRENT_MANIFEST_DEFINITION_INCOMPATIBLE'));
});

test('fingerprint identity contracts and revisions are checked without hashing SQL', () => {
  const manifest = copyManifest();
  manifest.identityContracts.queryFingerprintFormatVersion += 1;
  const identityResult = validateManifest(manifest);
  assert.ok(violationCodes(identityResult).includes('IDENTITY_CONTRACTS_INCOMPATIBLE'));
  assert.equal(Object.hasOwn(identityResult, 'manifest'), false);

  const unsupported = copyManifest();
  unsupported.blocks.find((entry) => entry.id === 'S01').fingerprintMetadata = {
    formatVersion: 1,
  };
  const unsupportedResult = validateManifest(unsupported);
  assert.ok(violationCodes(unsupportedResult).includes('BLOCK_FIELD_UNSUPPORTED'));
  assert.equal(Object.hasOwn(unsupportedResult, 'manifest'), false);
});

test('fixed policy requires a non-empty, block-bound manifest inventory', () => {
  const fixedSlice = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'fixed:context',
    provenance: SLICE_PROVENANCE.MANIFEST_FIXED,
  });
  const valid = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
    slices: [fixedSlice],
  }));
  assert.equal(valid.valid, true);
  assert.equal(valid.slices.length, 1);
  assert.equal(valid.slices[0].provenance, SLICE_PROVENANCE.MANIFEST_FIXED);
  assert.equal(valid.planAuthorized, false);

  const empty = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
    slices: [],
  }));
  assert.ok(violationCodes(empty).includes('FIXED_SLICE_LIST_EMPTY'));

  const missing = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
  }));
  assert.ok(violationCodes(missing).includes('FIXED_SLICE_LIST_REQUIRED'));

  const wrongProvenance = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'fixed:wrong-provenance',
    provenance: SLICE_PROVENANCE.DISCOVERY_COMPLETE,
  });
  const wrongPolicy = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
    slices: [wrongProvenance],
  }));
  assert.ok(violationCodes(wrongPolicy).includes('SLICE_PROVENANCE_POLICY_MISMATCH'));
});

test('discovery policy requires an explicit inventory and completeness state', () => {
  const completeSlice = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'discovered:one',
    provenance: SLICE_PROVENANCE.DISCOVERY_COMPLETE,
  });
  const complete = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [completeSlice],
    completeness: SLICE_DISCOVERY_COMPLETENESS.COMPLETE,
  }));
  assert.equal(complete.valid, true);
  assert.equal(complete.slices[0].coverage, 'DECLARED');
  assert.equal(complete.planAuthorized, false);

  const incompleteSlice = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'discovered:partial',
    provenance: SLICE_PROVENANCE.DISCOVERY_INCOMPLETE,
  });
  for (const completeness of [
    SLICE_DISCOVERY_COMPLETENESS.INCOMPLETE,
    SLICE_DISCOVERY_COMPLETENESS.UNKNOWN,
  ]) {
    const incomplete = validateManifest(legacyManifestWithPolicy({
      kind: SLICE_POLICY.DISCOVERY,
      slices: [incompleteSlice],
      completeness,
    }));
    assert.equal(incomplete.valid, true);
    assert.equal(incomplete.slices[0].coverage, 'UNKNOWN');
  }

  const emptyUnknown = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [],
    completeness: SLICE_DISCOVERY_COMPLETENESS.UNKNOWN,
  }));
  assert.equal(emptyUnknown.valid, true);
  assert.equal(emptyUnknown.slices.length, 0);

  const emptyComplete = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [],
    completeness: SLICE_DISCOVERY_COMPLETENESS.COMPLETE,
  }));
  assert.equal(emptyComplete.valid, true);
  assert.equal(emptyComplete.slices.length, 0);
  assert.equal(
    emptyComplete.manifest.blocks.find((block) => block.id === 'S01')
      .slicePolicy.completeness,
    SLICE_DISCOVERY_COMPLETENESS.COMPLETE,
  );

  const missingInventory = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    completeness: SLICE_DISCOVERY_COMPLETENESS.UNKNOWN,
  }));
  assert.ok(violationCodes(missingInventory).includes('DISCOVERY_INVENTORY_REQUIRED'));

  const missingCompleteness = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [],
  }));
  assert.ok(violationCodes(missingCompleteness).includes('DISCOVERY_COMPLETENESS_REQUIRED'));

  const invalidCompleteness = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [],
    completeness: 'MAYBE',
  }));
  assert.ok(violationCodes(invalidCompleteness).includes('DISCOVERY_COMPLETENESS_INVALID'));

  const contradictory = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.DISCOVERY,
    slices: [completeSlice],
    completeness: SLICE_DISCOVERY_COMPLETENESS.UNKNOWN,
  }));
  assert.ok(violationCodes(contradictory).includes('SLICE_PROVENANCE_POLICY_MISMATCH'));
});

test('unsegmented policies reject descriptors and slice identities remain bound', () => {
  const withSlices = copyManifest();
  withSlices.blocks.find((block) => block.id === 'S01').slicePolicy.slices = [];
  assert.ok(violationCodes(validateManifest(withSlices))
    .includes('UNSEGMENTED_SLICES_FORBIDDEN'));

  const misplaced = createSliceDescriptor({
    blockId: 'R01',
    scopeKey: 'misplaced',
    provenance: SLICE_PROVENANCE.MANIFEST_FIXED,
  });
  const wrongBlock = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
    slices: [misplaced],
  }));
  assert.ok(violationCodes(wrongBlock).includes('SLICE_BLOCK_REFERENCE_MISMATCH'));

  const duplicate = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'fixed:duplicate',
    provenance: SLICE_PROVENANCE.MANIFEST_FIXED,
  });
  const duplicateResult = validateManifest(legacyManifestWithPolicy({
    kind: SLICE_POLICY.FIXED,
    slices: [duplicate, duplicate],
  }));
  assert.ok(violationCodes(duplicateResult).includes('SLICE_ID_DUPLICATE'));

  const unknownObject = copyManifest();
  unknownObject.blocks.find((block) => block.id === 'S11')
    .functionalScope.objectRefs = ['not_a_known_object'];
  assert.ok(violationCodes(validateManifest(unknownObject))
    .includes('OBJECT_REFERENCE_UNKNOWN'));
});

test('recognized legacy manifests are structurally readable but never plan-authorized', () => {
  const result = validateManifest(legacyManifest());

  assert.equal(result.valid, true);
  assert.equal(result.manifestClassification, 'LEGACY_READ_ONLY');
  assert.equal(result.states.structural, VALIDATION_STATE.STRUCTURE_VALIDATED);
  assert.equal(result.states.planning, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
  assert.equal(result.slices.length, 0);
  assert.ok(result.manifest.blocks
    .filter((block) => block.scopeActivation === 'IN_SCOPE')
    .every((block) => !Object.hasOwn(block, 'slicePolicy')));
  assert.throws(() => assertPlanningAuthorized(result), /PLANNING_NOT_AUTHORIZED/);
});

test('unsupported manifest versions never return a validated representation', () => {
  const unsupported = copyManifest();
  unsupported.version = '9.9.9';
  const result = validateManifest(unsupported);

  assert.equal(result.valid, false);
  assert.ok(violationCodes(result).includes('MANIFEST_VERSION_UNSUPPORTED'));
  assert.equal(Object.hasOwn(result, 'manifest'), false);
});

test('non-data proxy inputs become structured violations rather than escaping errors', () => {
  const hostileRoot = new Proxy({}, {
    getPrototypeOf() {
      throw new Error('unexposed internal error');
    },
  });
  const result = validateManifest(hostileRoot);

  assert.equal(result.valid, false);
  assert.deepEqual(violationCodes(result), ['MANIFEST_NOT_OBJECT']);
  assert.equal(JSON.stringify(result).includes('unexposed internal error'), false);
});

test('dangerous JSON keys are rejected before validation can create authority', () => {
  const hostile = copyManifest();
  Object.defineProperty(hostile.blocks[0].functionalScope, '__proto__', {
    enumerable: true,
    value: { polluted: true },
  });
  const result = validateManifest(hostile);

  assert.equal(result.valid, false);
  assert.ok(violationCodes(result).includes('MANIFEST_NOT_SAFE_JSON'));
  assert.equal(isValidatedManifestResult(result), false);
  assert.equal(Object.prototype.polluted, undefined);
});

test('validation snapshots are immutable and independent of later source mutation', () => {
  const source = copyManifest();
  const result = validateManifest(source);
  source.version = '1.0.0';
  source.blocks[0].id = 'ZZZ';
  source.blocks[0].slicePolicy.kind = SLICE_POLICY.FIXED;

  assert.equal(result.manifest.version, MANIFEST_VERSION);
  assert.equal(result.manifest.blocks[0].id, MANIFEST.blocks[0].id);
  assert.equal(result.manifest.blocks[0].slicePolicy.kind, SLICE_POLICY.UNSEGMENTED);
  assert.notEqual(result.manifest.blocks[0].slicePolicy, source.blocks[0].slicePolicy);
  assert.equal(Object.isFrozen(result.manifest), true);
  assert.equal(Object.isFrozen(result.manifest.blocks[0]), true);
  assert.equal(Object.isFrozen(result.manifest.blocks[0].slicePolicy), true);
  assert.throws(() => {
    result.manifest.version = '1.0.0';
  }, TypeError);
});

test('independent violations accumulate and invalid input never returns a validated result', () => {
  const manifest = copyManifest();
  manifest.blocks[0].executionAllowed = true;
  manifest.blocks[1].dependencies = ['MISSING'];
  manifest.blocks[2].expectedOutput.fields = [];
  const result = validateManifest(manifest);

  assert.equal(result.valid, false);
  assert.equal(result.states.structural, VALIDATION_STATE.STRUCTURE_INVALID);
  assert.equal(result.states.responseContract, VALIDATION_STATE.RESPONSE_CONTRACT_UNDEFINED);
  assert.equal(result.states.planning, VALIDATION_STATE.PLANNING_NOT_AUTHORIZED);
  assert.ok(violationCodes(result).includes('BLOCK_EXECUTION_MUST_REMAIN_DISABLED'));
  assert.ok(violationCodes(result).includes('DEPENDENCY_REFERENCE_UNKNOWN'));
  assert.ok(violationCodes(result).includes('OUTPUT_CONTRACT_INVALID'));
  assert.equal(Object.hasOwn(result, 'manifest'), false);
  assert.equal(isValidatedManifestResult(result), false);
});
