const assert = require('node:assert/strict');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { launchElectron } = require('./electron-start');

const createHarness = (spawnProcess) => {
  const parentProcess = new EventEmitter();
  parentProcess.env = { EXISTING_VALUE: 'preserved' };
  parentProcess.exitCode = undefined;
  const errors = [];
  const logger = { error: (...args) => errors.push(args) };
  const child = launchElectron({
    cwd: 'C:\\nexa\\desktop',
    executable: 'electron-test-binary',
    logger,
    parentProcess,
    spawnProcess,
  });

  return { child, errors, parentProcess };
};

test('launches Electron with the development marker and propagates its exit code', () => {
  const childProcess = new EventEmitter();
  childProcess.kill = () => true;
  let spawnArguments;
  const harness = createHarness((...args) => {
    spawnArguments = args;
    return childProcess;
  });

  assert.equal(harness.child, childProcess);
  assert.deepEqual(spawnArguments, [
    'electron-test-binary',
    ['.'],
    {
      cwd: 'C:\\nexa\\desktop',
      stdio: 'inherit',
      env: {
        EXISTING_VALUE: 'preserved',
        NEXASTRIKE_ELECTRON_DEV: '1',
      },
    },
  ]);

  childProcess.emit('exit', 7, null);
  assert.equal(harness.parentProcess.exitCode, 7);
  assert.equal(harness.parentProcess.listenerCount('SIGINT'), 0);
  assert.equal(harness.parentProcess.listenerCount('SIGTERM'), 0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`forwards ${signal} and propagates the conventional signal exit code`, () => {
    const childProcess = new EventEmitter();
    const receivedSignals = [];
    childProcess.kill = (receivedSignal) => {
      receivedSignals.push(receivedSignal);
      return true;
    };
    const harness = createHarness(() => childProcess);

    harness.parentProcess.emit(signal);
    assert.deepEqual(receivedSignals, [signal]);

    childProcess.emit('exit', null, signal);
    assert.equal(
      harness.parentProcess.exitCode,
      128 + os.constants.signals[signal],
    );
    assert.equal(harness.parentProcess.listenerCount(signal), 0);
  });
}

test('removes signal handlers when Electron exits first', () => {
  const childProcess = new EventEmitter();
  const receivedSignals = [];
  childProcess.kill = (signal) => {
    receivedSignals.push(signal);
    return true;
  };
  const harness = createHarness(() => childProcess);

  childProcess.emit('exit', 0, null);
  harness.parentProcess.emit('SIGINT');

  assert.equal(harness.parentProcess.exitCode, 0);
  assert.deepEqual(receivedSignals, []);
});

test('reports asynchronous spawn errors and removes signal handlers', () => {
  const childProcess = new EventEmitter();
  childProcess.kill = () => true;
  const harness = createHarness(() => childProcess);

  childProcess.emit('error', new Error('spawn failed'));
  harness.parentProcess.emit('SIGTERM');

  assert.equal(harness.parentProcess.exitCode, 1);
  assert.equal(harness.errors.length, 1);
  assert.equal(harness.parentProcess.listenerCount('SIGINT'), 0);
  assert.equal(harness.parentProcess.listenerCount('SIGTERM'), 0);
});

test('reports synchronous spawn errors without installing signal handlers', () => {
  const error = new Error('spawn failed');
  const harness = createHarness(() => { throw error; });

  assert.equal(harness.child, undefined);
  assert.equal(harness.parentProcess.exitCode, 1);
  assert.equal(harness.errors[0][1], error);
  assert.equal(harness.parentProcess.listenerCount('SIGINT'), 0);
  assert.equal(harness.parentProcess.listenerCount('SIGTERM'), 0);
});
