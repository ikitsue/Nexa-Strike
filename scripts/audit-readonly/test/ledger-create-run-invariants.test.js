'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { createSliceDescriptor } = require('../contracts');
const productionLedger = require('../ledger');
const {
  loadIsolatedLedger,
  testInitialModuleFailure,
} = require('./helpers/isolated-ledger-loader');

const CREATED_AT = '2026-11-25T09:00:00.000Z';
const STARTED_AT = '2026-11-25T09:00:01.000Z';
const CLOSED_AT = '2026-11-25T09:10:00.000Z';

function createFixture(manifestJsonOverride) {
  const harness = loadIsolatedLedger();
  const { MANIFEST, MANIFEST_JSON } = harness.loadDependency('./manifest');
  const { createManifestValidator } = harness.loadDependency('./manifest-validator');
  const validator = createManifestValidator();
  const manifestJson = manifestJsonOverride === undefined
    ? MANIFEST_JSON
    : manifestJsonOverride;
  const validation = validator.validateManifest(manifestJson);
  if (!validator.isValidatedManifestResult(validation)) {
    throw new Error('Test manifest did not produce an authenticated validation result');
  }
  const identity = validator.getManifestIdentity(validation);
  const ledger = harness.createLedgerSession(validator, validation);
  return {
    harness,
    identity,
    ledger,
    manifestJson,
    validation,
    validator,
  };
}

function createRun(ledger, manifestDigest) {
  return ledger.runScenario('create-run', manifestDigest, CREATED_AT);
}

function snapshotJson(ledger, runId) {
  return JSON.parse(JSON.stringify(ledger.getRunSnapshot(runId)));
}

function assertUnpublished(ledger, before) {
  const after = ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
  assert.throws(() => ledger.getRunSnapshot('run-1'), /Unknown run ID/);
}

function diagnosticRun(state, runId) {
  const entry = state.runs.entries.find(([key]) => key === runId);
  return entry && entry[1];
}

function diagnosticProperty(value, key) {
  const property = value.properties.find(([name]) => name === key);
  return property && property[1];
}

function diagnosticMapValue(value, key) {
  const entry = value.entries.find(([entryKey]) => entryKey === key);
  return entry && entry[1];
}

function createTwoRunFixture() {
  const fixture = createFixture();
  createRun(fixture.ledger, fixture.identity.manifestDigest);
  createRun(fixture.ledger, fixture.identity.manifestDigest);
  return fixture;
}

test('test instrumentation does not change the production ledger exports', () => {
  const harness = loadIsolatedLedger();
  assert.deepEqual(Reflect.ownKeys(productionLedger), ['createAuditRuntime']);
  assert.equal(Object.isFrozen(productionLedger), true);
  assert.deepEqual(Reflect.ownKeys(harness), [
    'createLedgerSession',
    'loadDependency',
    'testValidatorFactoryFailure',
  ]);

  const { MANIFEST, MANIFEST_JSON } = harness.loadDependency('./manifest');
  const { createManifestValidator } = harness.loadDependency('./manifest-validator');
  const validator = createManifestValidator();
  const validation = validator.validateManifest(MANIFEST_JSON);
  const ledger = harness.createLedgerSession(validator, validation);
  const diagnostics = ledger.inspect();
  assert.strictEqual(Object.getPrototypeOf(MANIFEST), Object.prototype);
  assert.strictEqual(Object.getPrototypeOf(validation), Object.prototype);
  assert.strictEqual(Object.getPrototypeOf(diagnostics), Object.prototype);
  assert.strictEqual(Object.getPrototypeOf(diagnostics.runs), Object.prototype);
  assert.strictEqual(validator.validateManifest.constructor, Function);
  assert.deepEqual(Reflect.ownKeys(ledger), [
    'runScenario',
    'inspect',
    'getRunSnapshot',
    'interceptionStatus',
  ]);
  assert.equal('createRun' in ledger, false);
  assert.equal('startBlock' in ledger, false);
  assert.equal('closeRun' in ledger, false);
  assert.equal('__testInspectState' in ledger, false);
  assert.equal('ledgerState' in ledger, false);
  assert.throws(() => ledger.runScenario('ledgerState'), /Unsupported isolated ledger scenario/);
  assert.throws(
    () => ledger.runScenario('create-run', () => {}, CREATED_AT),
    /accept only their declared string arguments/,
  );
  assert.equal('context' in harness, false);
  assert.throws(
    () => harness.loadDependency('./ledger'),
    /No isolated dependency bridge is defined/,
  );

  assert.throws(
    () => harness.testValidatorFactoryFailure(),
    (error) => {
      assert.strictEqual(Object.getPrototypeOf(error), Error.prototype);
      assert.equal(error.name, 'Error');
      assert.equal(error.message, 'TEST_INJECTED_VALIDATOR_FACTORY_FAILURE');
      assert.equal(error.cause, undefined);
      assert.equal(error.stack.includes('manifest-validator.js'), false);
      return true;
    },
  );
  assert.throws(
    () => harness.testValidatorFactoryFailure(() => {}),
    /accepts no arguments/,
  );
  const recoveredValidator = createManifestValidator();
  assert.equal(typeof recoveredValidator.validateManifest, 'function');
});

test('copy boundary rejects objects without invoking caller toJSON or getters', () => {
  const fixture = createFixture();
  const { createManifestDigest } = fixture.harness.loadDependency('./fingerprints');
  const before = fixture.ledger.inspect();
  let executions = 0;
  const untrusted = {};
  Object.defineProperties(untrusted, {
    toJSON: {
      enumerable: true,
      value() {
        executions += 1;
        return fixture.manifestJson;
      },
    },
    manifest: {
      enumerable: true,
      get() {
        executions += 1;
        return fixture.manifestJson;
      },
    },
  });

  assert.throws(
    () => fixture.validator.validateManifest(untrusted),
    /JSON text only/,
  );
  assert.throws(
    () => createManifestDigest(untrusted),
    /JSON text only/,
  );
  assert.throws(
    () => fixture.harness.createLedgerSession(fixture.validator, untrusted),
    /JSON text only/,
  );
  assert.throws(
    () => fixture.ledger.runScenario('create-run', untrusted, CREATED_AT),
    /declared string arguments/,
  );
  assert.equal(executions, 0);

  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
  assert.throws(() => fixture.ledger.getRunSnapshot('run-1'), /Unknown run ID/);
});

test('copy boundary rejects proxies without invoking caller traps', () => {
  const fixture = createFixture();
  const before = fixture.ledger.inspect();
  let trapExecutions = 0;
  const untrusted = new Proxy({}, {
    get() {
      trapExecutions += 1;
      throw new Error('Caller get trap executed');
    },
    getOwnPropertyDescriptor() {
      trapExecutions += 1;
      throw new Error('Caller descriptor trap executed');
    },
    getPrototypeOf() {
      trapExecutions += 1;
      throw new Error('Caller prototype trap executed');
    },
    ownKeys() {
      trapExecutions += 1;
      throw new Error('Caller keys trap executed');
    },
  });

  assert.throws(
    () => fixture.validator.isValidatedManifestResult(untrusted),
    /JSON text only/,
  );
  assert.throws(
    () => fixture.validator.getManifestIdentity(untrusted),
    /JSON text only/,
  );
  assert.throws(
    () => fixture.harness.createLedgerSession(fixture.validator, untrusted),
    /JSON text only/,
  );
  assert.equal(trapExecutions, 0);
  assert.equal('ledgerState' in fixture.ledger, false);
  assert.equal('createRun' in fixture.ledger, false);
  assert.equal('startBlock' in fixture.ledger, false);
  assert.equal('closeRun' in fixture.ledger, false);
  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
});

test('initial VM module exceptions are bridged and failed cache entries can retry', () => {
  const { initialModuleError } = testInitialModuleFailure();

  assert.ok(initialModuleError instanceof Error);
  assert.strictEqual(Object.getPrototypeOf(initialModuleError), Error.prototype);
  assert.equal(initialModuleError.name, 'Error');
  assert.equal(initialModuleError.message, 'TEST_INJECTED_INITIAL_MODULE_FAILURE');
  assert.equal(Object.prototype.hasOwnProperty.call(initialModuleError, 'cause'), false);
  assert.equal(initialModuleError.stack.includes('ledger.js'), false);
  for (const key of Reflect.ownKeys(initialModuleError)) {
    assert.equal(typeof key, 'string');
    const value = initialModuleError[key];
    assert.ok(
      value === null
        || ['string', 'number', 'boolean', 'undefined'].includes(typeof value),
      `error property ${key} must be primitive`,
    );
  }
  assert.equal(initialModuleError.cacheEntryCleared, true);
  assert.equal(initialModuleError.interceptionHits, 1);
  assert.equal(initialModuleError.interceptionRestored, true);
  assert.equal(initialModuleError.retrySucceeded, true);
});

test('createRun rejects a forged validation result without publishing state', () => {
  const fixture = createFixture();
  const forgedResult = Object.freeze({
    valid: true,
    manifest: fixture.validation.manifest,
    planAuthorized: true,
  });
  const ledger = fixture.harness.createLedgerSession(
    fixture.validator,
    JSON.stringify(forgedResult),
  );
  const before = ledger.inspect();

  assert.throws(
    () => createRun(ledger, fixture.identity.manifestDigest),
    /not authentic/,
  );
  assertUnpublished(ledger, before);
});

test('createRun rejects a validation result from another validator', () => {
  const fixture = createFixture();
  const { createManifestValidator } = fixture.harness.loadDependency('./manifest-validator');
  const otherValidator = createManifestValidator();
  const otherValidation = otherValidator.validateManifest(fixture.manifestJson);
  const otherIdentity = otherValidator.getManifestIdentity(otherValidation);
  const ledger = fixture.harness.createLedgerSession(fixture.validator, otherValidation);
  const before = ledger.inspect();

  assert.throws(
    () => createRun(ledger, otherIdentity.manifestDigest),
    /not authentic/,
  );
  assertUnpublished(ledger, before);
});

test('createRun rejects a divergent digest and a valid retry keeps the original run ID', () => {
  const fixture = createFixture();
  const before = fixture.ledger.inspect();
  const wrongDigest = fixture.identity.manifestDigest.replace(
    /([a-f0-9])$/,
    (lastDigit) => (lastDigit === '0' ? '1' : '0'),
  );

  assert.notEqual(wrongDigest, fixture.identity.manifestDigest);
  assert.throws(
    () => createRun(fixture.ledger, wrongDigest),
    /identity and digest do not match/,
  );
  assertUnpublished(fixture.ledger, before);

  const run = createRun(
    fixture.ledger,
    fixture.identity.manifestDigest,
  );
  assert.equal(run.runId, 'run-1');
  assert.equal(fixture.ledger.inspect().nextRunNumber, 2);
});

test('mutating observer diagnostics cannot modify private ledger state', () => {
  const fixture = createTwoRunFixture();
  const before = fixture.ledger.inspect();
  const beforeSnapshots = ['run-1', 'run-2'].map(
    (runId) => snapshotJson(fixture.ledger, runId),
  );
  const beforeDiagnostic = JSON.stringify(before.runs);
  const expectedStateIdentity = before.stateIdentity;
  const expectedRunsIdentity = before.runsIdentity;

  function mutateDiagnostic(value) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        mutateDiagnostic(entry);
      }
      value.push('tampered');
    } else if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        mutateDiagnostic(value[key]);
      }
      value.tampered = true;
    }
  }

  before.stateIdentity = 'forged-state-identity';
  before.runsIdentity = 'forged-runs-identity';
  before.nextRunNumber = 100;
  mutateDiagnostic(before.runs);

  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, expectedStateIdentity);
  assert.equal(after.runsIdentity, expectedRunsIdentity);
  assert.equal(after.nextRunNumber, 3);
  assert.equal(JSON.stringify(after.runs), beforeDiagnostic);
  assert.deepEqual(
    ['run-1', 'run-2'].map((runId) => snapshotJson(fixture.ledger, runId)),
    beforeSnapshots,
  );
  assert.equal(
    createRun(fixture.ledger, fixture.identity.manifestDigest).runId,
    'run-3',
  );
});

test('a deep-copy failure midway through cloning does not publish the candidate state', () => {
  const fixture = createTwoRunFixture();
  const before = fixture.ledger.inspect();
  const beforeSnapshots = ['run-1', 'run-2'].map(
    (runId) => snapshotJson(fixture.ledger, runId),
  );
  assert.throws(
    () => fixture.ledger.runScenario(
      'create-run-copy-failure',
      fixture.identity.manifestDigest,
      CREATED_AT,
    ),
    /TEST_INJECTED_DEEP_COPY_FAILURE/,
  );
  const interception = fixture.ledger.interceptionStatus();
  assert.equal(interception.hits, 1);
  assert.equal(interception.yielded, 2);
  assert.equal(interception.restored, true);
  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
  assert.deepEqual(
    ['run-1', 'run-2'].map((runId) => snapshotJson(fixture.ledger, runId)),
    beforeSnapshots,
  );
  assert.throws(() => fixture.ledger.getRunSnapshot('run-3'), /Unknown run ID/);
  assert.equal(
    createRun(fixture.ledger, fixture.identity.manifestDigest).runId,
    'run-3',
  );
});

test('a run construction failure after candidate block preparation does not publish state', () => {
  const fixture = createTwoRunFixture();
  const before = fixture.ledger.inspect();
  const beforeSnapshots = ['run-1', 'run-2'].map(
    (runId) => snapshotJson(fixture.ledger, runId),
  );
  const beforeDiagnostic = JSON.stringify(before.runs);

  assert.throws(
    () => fixture.ledger.runScenario(
      'create-run-construction-failure',
      fixture.identity.manifestDigest,
      CREATED_AT,
    ),
    /TEST_INJECTED_RUN_CONSTRUCTION_FAILURE/,
  );
  const interception = fixture.ledger.interceptionStatus();
  assert.equal(interception.hits, 1);
  assert.equal(interception.completedBlocks, 1);
  assert.equal(interception.restored, true);

  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
  assert.equal(JSON.stringify(after.runs), beforeDiagnostic);
  assert.deepEqual(
    ['run-1', 'run-2'].map((runId) => snapshotJson(fixture.ledger, runId)),
    beforeSnapshots,
  );
  assert.throws(() => fixture.ledger.getRunSnapshot('run-3'), /Unknown run ID/);
  assert.equal(
    createRun(fixture.ledger, fixture.identity.manifestDigest).runId,
    'run-3',
  );
});

test('a snapshot failure does not publish the candidate state', () => {
  const fixture = createTwoRunFixture();
  const before = fixture.ledger.inspect();
  const beforeSnapshots = ['run-1', 'run-2'].map(
    (runId) => snapshotJson(fixture.ledger, runId),
  );
  assert.throws(
    () => fixture.ledger.runScenario(
      'create-run-snapshot-failure',
      fixture.identity.manifestDigest,
      CREATED_AT,
    ),
    /TEST_INJECTED_SNAPSHOT_FAILURE/,
  );
  const interception = fixture.ledger.interceptionStatus();
  assert.equal(interception.hits, 1);
  assert.equal(interception.restored, true);
  const after = fixture.ledger.inspect();
  assert.equal(after.stateIdentity, before.stateIdentity);
  assert.equal(after.runsIdentity, before.runsIdentity);
  assert.equal(after.nextRunNumber, before.nextRunNumber);
  assert.deepEqual(
    ['run-1', 'run-2'].map((runId) => snapshotJson(fixture.ledger, runId)),
    beforeSnapshots,
  );
  assert.throws(() => fixture.ledger.getRunSnapshot('run-3'), /Unknown run ID/);
  assert.equal(
    createRun(fixture.ledger, fixture.identity.manifestDigest).runId,
    'run-3',
  );
});

test('createRun preserves prior values and clones mutable structures into the candidate map', () => {
  const fixture = createTwoRunFixture();
  const before = fixture.ledger.inspect();
  const beforeSnapshots = ['run-1', 'run-2'].map(
    (runId) => snapshotJson(fixture.ledger, runId),
  );
  const priorRun = diagnosticRun(before, 'run-1');
  const priorBlocks = diagnosticProperty(priorRun, 'blocks');
  const priorBlock = diagnosticMapValue(priorBlocks, 'S01');

  createRun(fixture.ledger, fixture.identity.manifestDigest);

  const after = fixture.ledger.inspect();
  const copiedRun = diagnosticRun(after, 'run-1');
  const copiedBlocks = diagnosticProperty(copiedRun, 'blocks');
  const copiedBlock = diagnosticMapValue(copiedBlocks, 'S01');
  assert.notEqual(after.stateIdentity, before.stateIdentity);
  assert.notEqual(after.runsIdentity, before.runsIdentity);
  assert.notEqual(copiedRun.identity, priorRun.identity);
  assert.notEqual(copiedBlocks.identity, priorBlocks.identity);
  assert.notEqual(
    diagnosticProperty(copiedRun, 'manifestSnapshot').identity,
    diagnosticProperty(priorRun, 'manifestSnapshot').identity,
  );
  assert.notEqual(
    diagnosticProperty(copiedBlock, 'dependencies').identity,
    diagnosticProperty(priorBlock, 'dependencies').identity,
  );
  assert.notEqual(
    diagnosticProperty(copiedBlock, 'slices').identity,
    diagnosticProperty(priorBlock, 'slices').identity,
  );
  assert.notEqual(
    diagnosticProperty(copiedBlock, 'observations').identity,
    diagnosticProperty(priorBlock, 'observations').identity,
  );
  assert.deepEqual(
    ['run-1', 'run-2'].map((runId) => snapshotJson(fixture.ledger, runId)),
    beforeSnapshots,
  );
  assert.equal(after.nextRunNumber, before.nextRunNumber + 1);
});

test('closeRun closes a run with PLANNED blocks without changing their lifecycle', () => {
  const fixture = createFixture();
  const run = createRun(
    fixture.ledger,
    fixture.identity.manifestDigest,
  );
  const before = snapshotJson(fixture.ledger, run.runId);
  assert.ok(before.blocks.some((block) => block.lifecycleStatus === 'PLANNED'));

  const closed = fixture.ledger.runScenario('close-run', CLOSED_AT);

  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.closedAt, CLOSED_AT);
  assert.ok(closed.blocks.some((block) => block.lifecycleStatus === 'PLANNED'));
  assert.deepEqual(snapshotJson(fixture.ledger, run.runId), JSON.parse(JSON.stringify(closed)));
});

test('closeRun rejects a RUNNING block without changing the open run', () => {
  const fixture = createFixture();
  const run = createRun(
    fixture.ledger,
    fixture.identity.manifestDigest,
  );
  fixture.ledger.runScenario('start-block', STARTED_AT);
  const before = snapshotJson(fixture.ledger, run.runId);
  const beforeState = fixture.ledger.inspect();
  assert.equal(
    before.blocks.find((block) => block.blockId === 'S01').lifecycleStatus,
    'RUNNING',
  );

  assert.throws(
    () => fixture.ledger.runScenario('close-run', CLOSED_AT),
    /while a block or slice is RUNNING/,
  );

  const afterState = fixture.ledger.inspect();
  assert.equal(afterState.stateIdentity, beforeState.stateIdentity);
  assert.equal(afterState.runsIdentity, beforeState.runsIdentity);
  assert.equal(
    diagnosticRun(afterState, run.runId).identity,
    diagnosticRun(beforeState, run.runId).identity,
  );
  assert.deepEqual(snapshotJson(fixture.ledger, run.runId), before);
});

test('closeRun rejects a RUNNING slice without publishing partial state', () => {
  const { MANIFEST_JSON } = loadIsolatedLedger().loadDependency('./manifest');
  const manifest = JSON.parse(MANIFEST_JSON);
  const descriptor = createSliceDescriptor({
    blockId: 'S01',
    scopeKey: 'close-run-running-slice',
    provenance: 'MANIFEST_FIXED',
  });
  manifest.version = '1.0.0';
  manifest.fingerprintingImplemented = false;
  delete manifest.identityContracts;
  for (const block of manifest.blocks) {
    delete block.blockVersion;
    delete block.definitionRevision;
    delete block.slicePolicy;
  }
  const blockDefinition = manifest.blocks.find((block) => block.id === 'S01');
  blockDefinition.slicePolicy = {
    kind: 'FIXED',
    slices: [descriptor],
  };
  const fixture = createFixture(JSON.stringify(manifest));
  const run = createRun(
    fixture.ledger,
    fixture.identity.manifestDigest,
  );
  fixture.ledger.runScenario(
    'prepare-running-slice',
    JSON.stringify(descriptor),
    CREATED_AT,
    STARTED_AT,
  );

  const beforeSnapshot = snapshotJson(fixture.ledger, run.runId);
  const beforeState = fixture.ledger.inspect();
  const beforeRun = diagnosticRun(beforeState, run.runId);
  const beforeBlocks = diagnosticProperty(beforeRun, 'blocks');
  const beforeBlock = diagnosticMapValue(beforeBlocks, 'S01');
  const beforeSlices = diagnosticProperty(beforeBlock, 'slices');
  const beforeSlice = diagnosticMapValue(beforeSlices, descriptor.sliceId);
  assert.equal(beforeSnapshot.status, 'OPEN');
  assert.equal(beforeSlice.properties.find(([key]) => key === 'lifecycleStatus')[1], 'RUNNING');

  assert.throws(
    () => fixture.ledger.runScenario('close-run', CLOSED_AT),
    /while a block or slice is RUNNING/,
  );

  const afterState = fixture.ledger.inspect();
  const afterRun = diagnosticRun(afterState, run.runId);
  const afterBlocks = diagnosticProperty(afterRun, 'blocks');
  const afterBlock = diagnosticMapValue(afterBlocks, 'S01');
  const afterSlices = diagnosticProperty(afterBlock, 'slices');
  const afterSlice = diagnosticMapValue(afterSlices, descriptor.sliceId);
  assert.equal(afterState.stateIdentity, beforeState.stateIdentity);
  assert.equal(afterState.runsIdentity, beforeState.runsIdentity);
  assert.equal(afterState.nextRunNumber, beforeState.nextRunNumber);
  assert.equal(afterRun.identity, beforeRun.identity);
  assert.equal(afterBlocks.identity, beforeBlocks.identity);
  assert.equal(afterBlock.identity, beforeBlock.identity);
  assert.equal(afterSlices.identity, beforeSlices.identity);
  assert.equal(afterSlice.identity, beforeSlice.identity);
  assert.deepEqual(snapshotJson(fixture.ledger, run.runId), beforeSnapshot);
  assert.equal(snapshotJson(fixture.ledger, run.runId).status, 'OPEN');
  assert.equal(snapshotJson(fixture.ledger, run.runId).closedAt, null);
});

test('a closeRun snapshot failure does not publish the closed run', () => {
  const fixture = createFixture();
  const run = createRun(
    fixture.ledger,
    fixture.identity.manifestDigest,
  );
  const beforeSnapshot = snapshotJson(fixture.ledger, run.runId);
  const beforeState = fixture.ledger.inspect();
  const beforeRun = diagnosticRun(beforeState, run.runId);
  const beforeBlocks = diagnosticProperty(beforeRun, 'blocks');

  assert.equal(beforeSnapshot.status, 'OPEN');
  assert.equal(beforeSnapshot.closedAt, null);
  assert.throws(
    () => fixture.ledger.runScenario('close-run-snapshot-failure', CLOSED_AT),
    /TEST_INJECTED_CLOSE_RUN_SNAPSHOT_FAILURE/,
  );
  const interception = fixture.ledger.interceptionStatus();
  assert.equal(interception.hits, 1);
  assert.equal(interception.restored, true);

  const afterState = fixture.ledger.inspect();
  const afterRun = diagnosticRun(afterState, run.runId);
  assert.equal(afterState.stateIdentity, beforeState.stateIdentity);
  assert.equal(afterState.runsIdentity, beforeState.runsIdentity);
  assert.equal(afterState.nextRunNumber, beforeState.nextRunNumber);
  assert.equal(afterRun.identity, beforeRun.identity);
  assert.equal(
    diagnosticProperty(afterRun, 'blocks').identity,
    beforeBlocks.identity,
  );
  assert.deepEqual(snapshotJson(fixture.ledger, run.runId), beforeSnapshot);
  assert.equal(snapshotJson(fixture.ledger, run.runId).status, 'OPEN');
  assert.equal(snapshotJson(fixture.ledger, run.runId).closedAt, null);

  const closed = fixture.ledger.runScenario('close-run', CLOSED_AT);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.closedAt, CLOSED_AT);
  assert.deepEqual(
    snapshotJson(fixture.ledger, run.runId),
    JSON.parse(JSON.stringify(closed)),
  );
});

test('manifest digest helper is the digest used by the fixture validator', () => {
  const fixture = createFixture();
  const { createManifestDigest } = fixture.harness.loadDependency('./fingerprints');
  assert.equal(
    fixture.identity.manifestDigest,
    createManifestDigest(fixture.manifestJson),
  );
});
