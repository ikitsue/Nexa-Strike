'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const ledgerPath = path.resolve(__dirname, '..', '..', 'ledger.js');
const requireFromLedger = createRequire(ledgerPath);
const auditRoot = path.dirname(ledgerPath);

const moduleExportPattern = /module\.exports = Object\.freeze\(\{\r?\n([ \t]*createAuditRuntime,)(\r?\n\}\);)/g;
const ledgerReturnPattern = /(  return Object\.freeze\(\{\r?\n    createRun,\r?\n    addSlice,\r?\n    startBlock,\r?\n    startSlice,\r?\n    recordBlockOutcome,\r?\n    recordSliceOutcome,\r?\n    closeRun,\r?\n    getRun,\r?\n    exportRedacted,\r?\n)(  \}\);)/g;

function findExactlyOne(source, pattern, label) {
  const matcher = new RegExp(pattern.source, pattern.flags);
  const matches = [];
  let match = matcher.exec(source);

  while (match) {
    matches.push(match);
    if (match[0].length === 0) {
      matcher.lastIndex += 1;
    }
    match = matcher.exec(source);
  }

  if (matches.length !== 1) {
    throw new Error(`${label}: expected exactly one source match, found ${matches.length}`);
  }
  return matches[0];
}

function getLineEnding(text, label) {
  const lineEndings = text.match(/\r?\n/g) || [];
  const uniqueLineEndings = new Set(lineEndings);
  if (uniqueLineEndings.size !== 1) {
    throw new Error(`${label}: expected a consistent line ending`);
  }
  return lineEndings[0];
}

function replacePatternExactlyOnce(source, pattern, label, buildReplacement) {
  const match = findExactlyOne(source, pattern, label);
  const replacement = buildReplacement(match);
  const transformed = source.slice(0, match.index)
    + replacement
    + source.slice(match.index + match[0].length);
  return {
    source: transformed,
    original: match[0],
    replacement,
  };
}

function replaceLiteralExactlyOnce(source, original, replacement, label) {
  const firstIndex = source.indexOf(original);
  if (firstIndex === -1 || source.indexOf(original, firstIndex + original.length) !== -1) {
    throw new Error(`${label}: expected exactly one literal match`);
  }
  return source.slice(0, firstIndex)
    + replacement
    + source.slice(firstIndex + original.length);
}

function instrumentLedgerSource(source) {
  const ledgerChange = replacePatternExactlyOnce(
    source,
    ledgerReturnPattern,
    'Private ledger return',
    (match) => {
      const lineEnding = getLineEnding(match[0], 'Private ledger return');
      return `${match[1]}    __testInspectState: (() => {${lineEnding}`
        + `      const identities = new WeakMap();${lineEnding}`
        + `      let nextIdentity = 1;${lineEnding}`
        + `      function identityOf(value) {${lineEnding}`
        + `        let identity = identities.get(value);${lineEnding}`
        + `        if (!identity) {${lineEnding}`
        + `          identity = \`private-object-\${nextIdentity}\`;${lineEnding}`
        + `          nextIdentity += 1;${lineEnding}`
        + `          identities.set(value, identity);${lineEnding}`
        + `        }${lineEnding}`
        + `        return identity;${lineEnding}`
        + `      }${lineEnding}`
        + `      function copyDiagnostic(value, seen = new Map()) {${lineEnding}`
        + `        if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {${lineEnding}`
        + `          return value;${lineEnding}`
        + `        }${lineEnding}`
        + `        if (typeof value === 'function') {${lineEnding}`
        + `          throw new TypeError('Test diagnostics cannot contain functions');${lineEnding}`
        + `        }${lineEnding}`
        + `        const identity = identityOf(value);${lineEnding}`
        + `        if (seen.has(value)) {${lineEnding}`
        + `          return { kind: 'Reference', identity };${lineEnding}`
        + `        }${lineEnding}`
        + `        seen.set(value, true);${lineEnding}`
        + `        if (value instanceof Map) {${lineEnding}`
        + `          if (Reflect.ownKeys(value).length !== 0) {${lineEnding}`
        + `            throw new TypeError('Test diagnostics cannot omit custom Map properties');${lineEnding}`
        + `          }${lineEnding}`
        + `          const entries = [];${lineEnding}`
        + `          for (const [key, entry] of value) {${lineEnding}`
        + `            entries.push([copyDiagnostic(key, seen), copyDiagnostic(entry, seen)]);${lineEnding}`
        + `          }${lineEnding}`
        + `          return { kind: 'Map', identity, entries };${lineEnding}`
        + `        }${lineEnding}`
        + `        if (Array.isArray(value)) {${lineEnding}`
        + `          for (const key of Reflect.ownKeys(value)) {${lineEnding}`
        + `            if (key !== 'length' && (typeof key !== 'string'${lineEnding}`
        + `              || !Number.isInteger(Number(key))${lineEnding}`
        + `              || String(Number(key)) !== key${lineEnding}`
        + `              || Number(key) >= value.length)) {${lineEnding}`
        + `              throw new TypeError('Test diagnostics cannot omit custom array properties');${lineEnding}`
        + `            }${lineEnding}`
        + `          }${lineEnding}`
        + `          const items = [];${lineEnding}`
        + `          for (let index = 0; index < value.length; index += 1) {${lineEnding}`
        + `            const descriptor = Object.getOwnPropertyDescriptor(value, String(index));${lineEnding}`
        + `            if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {${lineEnding}`
        + `              throw new TypeError('Test diagnostics require data-only arrays');${lineEnding}`
        + `            }${lineEnding}`
        + `            items.push(copyDiagnostic(descriptor.value, seen));${lineEnding}`
        + `          }${lineEnding}`
        + `          return { kind: 'Array', identity, items };${lineEnding}`
        + `        }${lineEnding}`
        + `        const prototype = Object.getPrototypeOf(value);${lineEnding}`
        + `        if (prototype !== Object.prototype && prototype !== null) {${lineEnding}`
        + `          throw new TypeError('Test diagnostics require plain objects');${lineEnding}`
        + `        }${lineEnding}`
        + `        const properties = [];${lineEnding}`
        + `        for (const key of Reflect.ownKeys(value)) {${lineEnding}`
        + `          if (typeof key !== 'string') {${lineEnding}`
        + `            throw new TypeError('Test diagnostics cannot contain symbol keys');${lineEnding}`
        + `          }${lineEnding}`
        + `          const descriptor = Object.getOwnPropertyDescriptor(value, key);${lineEnding}`
        + `          if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {${lineEnding}`
        + `            throw new TypeError('Test diagnostics require data-only objects');${lineEnding}`
        + `          }${lineEnding}`
        + `          properties.push([key, copyDiagnostic(descriptor.value, seen)]);${lineEnding}`
        + `        }${lineEnding}`
        + `        return { kind: 'Object', identity, properties };${lineEnding}`
        + `      }${lineEnding}`
        + `      return () => ({${lineEnding}`
        + `        stateIdentity: identityOf(ledgerState),${lineEnding}`
        + `        runsIdentity: identityOf(ledgerState.runs),${lineEnding}`
        + `        nextRunNumber: ledgerState.nextRunNumber,${lineEnding}`
        + `        runs: copyDiagnostic(ledgerState.runs),${lineEnding}`
        + `      });${lineEnding}`
        + `    })(),${lineEnding}${match[2]}`;
    },
  );
  const exportChange = replacePatternExactlyOnce(
    ledgerChange.source,
    moduleExportPattern,
    'Module export',
    (match) => {
      const lineEnding = getLineEnding(match[0], 'Module export');
      return `module.exports = Object.freeze({${lineEnding}`
        + `  createAuditRuntime,${lineEnding}`
        + `  __testCreateAuditLedger: createAuditLedger,${match[2]}`;
    },
  );

  let restored = replaceLiteralExactlyOnce(
    exportChange.source,
    exportChange.replacement,
    exportChange.original,
    'Reversing module export instrumentation',
  );
  restored = replaceLiteralExactlyOnce(
    restored,
    ledgerChange.replacement,
    ledgerChange.original,
    'Reversing state observer instrumentation',
  );
  if (restored !== source) {
    throw new Error('Instrumentation changed source outside the two approved insertions');
  }

  return exportChange.source;
}

function compileContextFunction(context, source, filename) {
  return new vm.Script(`(${source})`, { filename }).runInContext(context);
}

function createIsolatedLedgerRealm(probeInitialModuleFailure) {
  const context = vm.createContext(Object.create(null), {
    name: 'isolated-ledger-test',
  });
  context.Buffer = require('node:buffer').Buffer;
  const moduleCache = new Map();
  const bridgedErrors = new WeakSet();

  function readErrorString(error, property, fallback) {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) {
      return property === 'message' && typeof error === 'string' ? error : fallback;
    }
    try {
      const value = error[property];
      return typeof value === 'string' ? value : fallback;
    } catch {
      return fallback;
    }
  }

  function toHostError(error) {
    if (error !== null
      && (typeof error === 'object' || typeof error === 'function')
      && bridgedErrors.has(error)) {
      return error;
    }
    const hostError = new Error(readErrorString(error, 'message', 'VM operation failed'));
    hostError.name = readErrorString(error, 'name', 'Error');
    bridgedErrors.add(hostError);
    return hostError;
  }

  function invokeContext(callback) {
    try {
      return callback();
    } catch (error) {
      throw toHostError(error);
    }
  }

  function compileInContext(source, filename) {
    return invokeContext(() => compileContextFunction(context, source, filename));
  }

  const vmMapPrototype = invokeContext(
    () => vm.runInContext('Map.prototype', context),
  );
  const vmObjectFreeze = invokeContext(
    () => vm.runInContext('Object.freeze', context),
  );
  if (vmMapPrototype === Map.prototype || vmObjectFreeze === Object.freeze) {
    throw new Error('VM intrinsics are not isolated from the host process');
  }

  function makeRequire(parentPath) {
    const parentRequire = createRequire(parentPath);
    function isolatedRequire(request) {
      if (request.startsWith('node:')) {
        return parentRequire(request);
      }

      let resolvedPath;
      try {
        resolvedPath = parentRequire.resolve(request);
      } catch (error) {
        return parentRequire(request);
      }

      const relativePath = path.relative(auditRoot, resolvedPath);
      const isWithinAuditRoot = relativePath !== '..'
        && !relativePath.startsWith(`..${path.sep}`)
        && !path.isAbsolute(relativePath);
      if (isWithinAuditRoot && path.extname(resolvedPath) === '.js') {
        return loadModule(resolvedPath);
      }
      return parentRequire(request);
    }

    isolatedRequire.resolve = parentRequire.resolve.bind(parentRequire);
    return isolatedRequire;
  }

  function loadModule(filename) {
    const resolvedPath = path.resolve(filename);
    if (moduleCache.has(resolvedPath)) {
      return moduleCache.get(resolvedPath).exports;
    }

    let module;
    try {
      module = {
        exports: vm.runInContext('({})', context),
      };
      moduleCache.set(resolvedPath, module);
      const source = fs.readFileSync(resolvedPath, 'utf8');
      const moduleSource = resolvedPath === ledgerPath
        ? instrumentLedgerSource(source)
        : source;
      const wrapperSource = `(function (exports, require, module, __filename, __dirname) {\n`
        + `${moduleSource}\n`
        + '})';
      const wrapper = new vm.Script(wrapperSource, { filename: resolvedPath })
        .runInContext(context);
      wrapper(
        module.exports,
        makeRequire(resolvedPath),
        module,
        resolvedPath,
        path.dirname(resolvedPath),
      );
    } catch (error) {
      moduleCache.delete(resolvedPath);
      throw toHostError(error);
    }
    return module.exports;
  }

  let initialFailureInterception = null;
  if (probeInitialModuleFailure) {
  const installInitialModuleFailure = compileInContext(
      `() => {
        const originalFreeze = Object.freeze;
        let hits = 0;
        let restored = false;
        const replacement = function freezeWithInitialModuleFailure(value) {
          if (value
            && Reflect.ownKeys(value).length === 2
            && Reflect.ownKeys(value)[0] === 'createAuditRuntime'
            && Reflect.ownKeys(value)[1] === '__testCreateAuditLedger') {
            hits += 1;
            throw new Error('TEST_INJECTED_INITIAL_MODULE_FAILURE');
          }
          return originalFreeze(value);
        };
        Object.freeze = replacement;
        return {
          restore() {
            if (restored || Object.freeze !== replacement) {
              throw new Error('Initial module interception was not installed exactly once');
            }
            Object.freeze = originalFreeze;
            restored = true;
          },
          get hits() {
            return hits;
          },
          get restored() {
            return restored;
          },
        };
      }`,
      `${ledgerPath}#test-initial-module-failure`,
    );
    initialFailureInterception = invokeContext(() => installInitialModuleFailure());
  }

  if (probeInitialModuleFailure) {
    let initialError = null;
    try {
      loadModule(ledgerPath);
    } catch (error) {
      initialError = error;
    } finally {
      invokeContext(() => initialFailureInterception.restore());
    }
    const cacheEntryCleared = !moduleCache.has(ledgerPath);
    const interceptionHits = initialFailureInterception.hits;
    const interceptionRestored = initialFailureInterception.restored;
    let retrySucceeded = false;
    try {
      const retryExports = loadModule(ledgerPath);
      retrySucceeded = Reflect.ownKeys(retryExports).length === 2
        && typeof retryExports.createAuditRuntime === 'function'
        && typeof retryExports.__testCreateAuditLedger === 'function';
    } catch (error) {
      throw toHostError(error);
    }
    if (!initialError) {
      throw new Error('Initial module failure probe did not fail');
    }
    initialError.cacheEntryCleared = cacheEntryCleared;
    initialError.interceptionHits = interceptionHits;
    initialError.interceptionRestored = interceptionRestored;
    initialError.retrySucceeded = retrySucceeded;
    return { initialModuleError: initialError };
  }

  const isolatedApi = loadModule(ledgerPath);

  if (Reflect.ownKeys(isolatedApi).length !== 2
    || typeof isolatedApi.createAuditRuntime !== 'function'
    || typeof isolatedApi.__testCreateAuditLedger !== 'function') {
    throw new Error('Instrumented ledger exports have an unexpected shape');
  }

  const parseJsonInContext = compileInContext(
    '(json) => JSON.parse(json)',
    `${ledgerPath}#test-json-bridge`,
  );
  const validatorHandles = new WeakMap();
  const validationHandles = new WeakMap();
  const allowedDependencyPaths = new Set([
    requireFromLedger.resolve('./manifest'),
    requireFromLedger.resolve('./manifest-validator'),
    requireFromLedger.resolve('./fingerprints'),
  ]);

  function serializeTrustedContextValue(value) {
    const serialized = invokeContext(() => JSON.stringify(value));
    if (serialized === undefined) {
      throw new TypeError('The VM bridge only supports JSON-compatible values');
    }
    return serialized;
  }

  function copyFromContext(value) {
    return JSON.parse(serializeTrustedContextValue(value));
  }

  function copyToContext(jsonText) {
    if (typeof jsonText !== 'string') {
      throw new TypeError('The VM bridge accepts JSON text only');
    }
    return invokeContext(() => parseJsonInContext(jsonText));
  }

  function wrapValidation(validation) {
    const handle = copyFromContext(validation);
    validationHandles.set(handle, validation);
    return handle;
  }

  function wrapValidator(validator) {
    const handle = {
      validateManifest(manifest) {
        return wrapValidation(invokeContext(
          () => validator.validateManifest(copyToContext(manifest)),
        ));
      },
      isValidatedManifestResult(validation) {
        const rawValidation = validationHandles.has(validation)
          ? validationHandles.get(validation)
          : copyToContext(validation);
        return invokeContext(
          () => validator.isValidatedManifestResult(rawValidation),
        );
      },
      getManifestIdentity(validation) {
        const rawValidation = validationHandles.has(validation)
          ? validationHandles.get(validation)
          : copyToContext(validation);
        return copyFromContext(invokeContext(
          () => validator.getManifestIdentity(rawValidation),
        ));
      },
    };
    validatorHandles.set(handle, validator);
    return Object.freeze(handle);
  }

  const runScenarioInContext = compileInContext(
    `(ledger, scenario, serializedArguments) => {
      const args = JSON.parse(serializedArguments);
      const report = {
        result: null,
        error: null,
        interception: null,
      };
      const recordError = (error) => ({
        name: error && typeof error.name === 'string' ? error.name : 'Error',
        message: error && typeof error.message === 'string'
          ? error.message
          : 'VM scenario failed',
      });

      switch (scenario) {
        case 'create-run':
          try {
            report.result = ledger.createRun({
              manifestDigest: args[0],
              createdAt: args[1],
            });
          } catch (error) {
            report.error = recordError(error);
          }
          break;
        case 'start-block':
          try {
            report.result = ledger.startBlock('run-1', 'S01', args[0]);
          } catch (error) {
            report.error = recordError(error);
          }
          break;
        case 'prepare-running-slice':
          try {
            const descriptor = JSON.parse(args[0]);
            ledger.addSlice('run-1', 'S01', descriptor, { createdAt: args[1] });
            report.result = ledger.startSlice(
              'run-1',
              'S01',
              descriptor.sliceId,
              args[2],
            );
          } catch (error) {
            report.error = recordError(error);
          }
          break;
        case 'close-run':
          try {
            report.result = ledger.closeRun('run-1', args[0]);
          } catch (error) {
            report.error = recordError(error);
          }
          break;
        case 'get-run-snapshot':
          try {
            report.result = ledger.getRun(args[0]);
          } catch (error) {
            report.error = recordError(error);
          }
          break;
        case 'create-run-copy-failure': {
          const originalIterator = Map.prototype[Symbol.iterator];
          let yielded = 0;
          let hits = 0;
          let restored = false;
          const replacement = function iteratorWithInjectedFailure() {
            if (this.size !== 2 || !this.has('run-1') || !this.has('run-2')) {
              return originalIterator.call(this);
            }
            const iterator = originalIterator.call(this);
            return {
              next() {
                const item = iterator.next();
                if (item.done) {
                  return item;
                }
                yielded += 1;
                if (yielded === 2) {
                  hits += 1;
                  throw new Error('TEST_INJECTED_DEEP_COPY_FAILURE');
                }
                return item;
              },
              [Symbol.iterator]() {
                return this;
              },
            };
          };
          try {
            Map.prototype[Symbol.iterator] = replacement;
            try {
              report.result = ledger.createRun({
                manifestDigest: args[0],
                createdAt: args[1],
              });
            } catch (error) {
              report.error = recordError(error);
            }
          } finally {
            Map.prototype[Symbol.iterator] = originalIterator;
            restored = Map.prototype[Symbol.iterator] === originalIterator;
          }
          report.interception = { hits, yielded, restored };
          break;
        }
        case 'create-run-construction-failure': {
          const originalSet = Map.prototype.set;
          let candidateBlocks = null;
          let hits = 0;
          let completedBlocks = 0;
          let restored = false;
          const replacement = function setWithConstructionFailure(key, value) {
            if (!candidateBlocks
              && this instanceof Map
              && this.size === 0
              && value
              && value.blockId === key
              && Object.prototype.hasOwnProperty.call(value, 'lifecycleStatus')) {
              candidateBlocks = this;
            }
            if (this === candidateBlocks && this.size === 1) {
              hits += 1;
              completedBlocks = this.size;
              throw new Error('TEST_INJECTED_RUN_CONSTRUCTION_FAILURE');
            }
            return originalSet.call(this, key, value);
          };
          try {
            Map.prototype.set = replacement;
            try {
              report.result = ledger.createRun({
                manifestDigest: args[0],
                createdAt: args[1],
              });
            } catch (error) {
              report.error = recordError(error);
            }
          } finally {
            Map.prototype.set = originalSet;
            restored = Map.prototype.set === originalSet;
          }
          report.interception = { hits, completedBlocks, restored };
          break;
        }
        case 'create-run-snapshot-failure': {
          const originalFreeze = Object.freeze;
          let hits = 0;
          let restored = false;
          const replacement = function freezeWithInjectedFailure(value) {
            if (value
              && value.runId === 'run-3'
              && value.status === 'OPEN'
              && Object.prototype.hasOwnProperty.call(value, 'manifestSnapshot')
              && Array.isArray(value.blocks)) {
              hits += 1;
              throw new Error('TEST_INJECTED_SNAPSHOT_FAILURE');
            }
            return originalFreeze(value);
          };
          try {
            Object.freeze = replacement;
            try {
              report.result = ledger.createRun({
                manifestDigest: args[0],
                createdAt: args[1],
              });
            } catch (error) {
              report.error = recordError(error);
            }
          } finally {
            Object.freeze = originalFreeze;
            restored = Object.freeze === originalFreeze;
          }
          report.interception = { hits, restored };
          break;
        }
        case 'close-run-snapshot-failure': {
          const originalFreeze = Object.freeze;
          let hits = 0;
          let restored = false;
          const replacement = function freezeWithClosedSnapshotFailure(value) {
            if (value
              && value.runId === 'run-1'
              && value.status === 'CLOSED'
              && value.closedAt === args[0]
              && Object.prototype.hasOwnProperty.call(value, 'manifestSnapshot')
              && Array.isArray(value.blocks)) {
              hits += 1;
              throw new Error('TEST_INJECTED_CLOSE_RUN_SNAPSHOT_FAILURE');
            }
            return originalFreeze(value);
          };
          try {
            Object.freeze = replacement;
            try {
              report.result = ledger.closeRun('run-1', args[0]);
            } catch (error) {
              report.error = recordError(error);
            }
          } finally {
            Object.freeze = originalFreeze;
            restored = Object.freeze === originalFreeze;
          }
          report.interception = { hits, restored };
          break;
        }
        default:
          throw new TypeError('Unsupported isolated ledger scenario');
      }

      return report;
    }`,
    `${ledgerPath}#test-scenario-runner`,
  );
  const injectValidatorFactoryFailureInContext = compileInContext(
    `(factory) => {
      const originalWeakMap = WeakMap;
      let injected = false;
      function failValidatorCreation() {
        injected = true;
        throw new Error('TEST_INJECTED_VALIDATOR_FACTORY_FAILURE');
      }
      globalThis.WeakMap = failValidatorCreation;
      try {
        factory();
      } finally {
        globalThis.WeakMap = originalWeakMap;
      }
      return injected;
    }`,
    `${ledgerPath}#test-validator-factory-failure`,
  );

  function validateScenarioArguments(scenario, args) {
    let expectedCount;
    switch (scenario) {
      case 'create-run':
      case 'create-run-copy-failure':
      case 'create-run-construction-failure':
      case 'create-run-snapshot-failure':
        expectedCount = 2;
        break;
      case 'start-block':
      case 'close-run':
      case 'close-run-snapshot-failure':
      case 'get-run-snapshot':
        expectedCount = 1;
        break;
      case 'prepare-running-slice':
        expectedCount = 3;
        break;
      default:
        throw new TypeError('Unsupported isolated ledger scenario');
    }

    if (args.length !== expectedCount) {
      throw new TypeError('Isolated ledger scenarios accept only their declared string arguments');
    }
    for (let index = 0; index < args.length; index += 1) {
      if (typeof args[index] !== 'string') {
        throw new TypeError('Isolated ledger scenarios accept only their declared string arguments');
      }
    }
  }

  function createLedgerSession(validatorHandle, validationHandle) {
    const validator = validatorHandles.get(validatorHandle);
    if (!validator) {
      throw new TypeError('The VM ledger requires a validator created by this harness');
    }
    const validation = validationHandles.has(validationHandle)
      ? validationHandles.get(validationHandle)
      : copyToContext(validationHandle);
    const ledger = invokeContext(
      () => isolatedApi.__testCreateAuditLedger(validator, validation),
    );
    let lastInterception = null;

    function runScenario(scenario, ...args) {
      validateScenarioArguments(scenario, args);
      let serializedArguments = '[';
      for (let index = 0; index < args.length; index += 1) {
        if (index > 0) {
          serializedArguments += ',';
        }
        serializedArguments += JSON.stringify(args[index]);
      }
      serializedArguments += ']';
      const report = copyFromContext(invokeContext(
        () => runScenarioInContext(ledger, scenario, serializedArguments),
      ));
      lastInterception = report.interception;
      if (report.error) {
        const error = new Error(report.error.message);
        error.name = report.error.name;
        throw error;
      }
      return report.result;
    }

    return Object.freeze({
      runScenario,
      inspect() {
        return copyFromContext(invokeContext(() => ledger.__testInspectState()));
      },
      getRunSnapshot(runId) {
        if (typeof runId !== 'string') {
          throw new TypeError('Run ID must be a string');
        }
        return runScenario('get-run-snapshot', runId);
      },
      interceptionStatus() {
        return lastInterception === null
          ? null
          : { ...lastInterception };
      },
    });
  }

  function testValidatorFactoryFailure(...args) {
    if (args.length !== 0) {
      throw new TypeError('The validator failure scenario accepts no arguments');
    }
    const validatorModule = invokeContext(
      () => loadModule(requireFromLedger.resolve('./manifest-validator')),
    );
    return invokeContext(
      () => injectValidatorFactoryFailureInContext(
        validatorModule.createManifestValidator,
      ),
    );
  }

  function loadDependency(request) {
    const resolvedPath = requireFromLedger.resolve(request);
    if (!allowedDependencyPaths.has(resolvedPath)) {
      throw new Error(`No isolated dependency bridge is defined for: ${request}`);
    }
    const exports = invokeContext(() => loadModule(resolvedPath));
    const filename = path.basename(resolvedPath);

    if (filename === 'manifest.js') {
      const manifestJson = serializeTrustedContextValue(exports.MANIFEST);
      return Object.freeze({
        MANIFEST: JSON.parse(manifestJson),
        MANIFEST_JSON: manifestJson,
      });
    }
    if (filename === 'manifest-validator.js') {
      return Object.freeze({
        createManifestValidator() {
          return wrapValidator(invokeContext(
            () => exports.createManifestValidator(),
          ));
        },
      });
    }
    if (filename === 'fingerprints.js') {
      return Object.freeze({
        createManifestDigest(manifestJson) {
          return invokeContext(
            () => exports.createManifestDigest(copyToContext(manifestJson)),
          );
        },
      });
    }
    throw new Error(`No host bridge is defined for dependency: ${request}`);
  }

  return {
    createLedgerSession,
    loadDependency,
    testValidatorFactoryFailure,
  };
}

function loadIsolatedLedger() {
  return createIsolatedLedgerRealm(false);
}

function testInitialModuleFailure() {
  return createIsolatedLedgerRealm(true);
}

module.exports = Object.freeze({
  loadIsolatedLedger,
  testInitialModuleFailure,
});
