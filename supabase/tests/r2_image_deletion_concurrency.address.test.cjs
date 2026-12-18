'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  assertCleanupTargetIdentity,
  assertPostgresAddressMatches,
  consumeAttestationNonce,
  createSingleRunGate,
  deriveHarnessLockKeys,
  inspectionSigningPayload,
  parseAndVerifyExecutionManifest,
  parseConnectionUri,
  readExecutionManifest,
  readVerifiedFileOnce,
  runCleanupTransaction,
  validateExecutionManifest,
  verifyInspectionAttestation,
  verifyInspectionSignature,
} = require('./r2_image_deletion_concurrency.cjs');
const LINUX_REGISTRY_AVAILABLE = process.platform === 'linux';

const makeManifest = () => {
  const runId = '01234567-89ab-4def-8123-456789abcdef';
  const suffix = runId.replaceAll('-', '');
  const projectId = `nexa-r2-${suffix}`;
  const containerId = 'a'.repeat(64);
  const clientContainerId = 'c'.repeat(64);
  const networkId = 'b'.repeat(64);
  const containerName = `supabase_db_${projectId}`;
  const clientName = `nexa-r2-${suffix}-runner`;
  const networkName = `nexa-r2-${suffix}-net`;
  return {
    schemaVersion: 2,
    runId,
    attestorId: 'docker-orchestrator.test',
    attestationNonce: crypto.randomUUID(),
    inspectedAt: new Date().toISOString(),
    expected: {
      projectId,
      database: {
        name: `nexa_r2_concurrency_${suffix}`,
        containerId,
        containerName,
        host: 'db',
        port: 5432,
        serverAddress: '172.19.0.2',
        passwordFile: '/run/secrets/postgres_password',
      },
      client: {
        containerId: clientContainerId,
        containerName: clientName,
      },
      network: {
        id: networkId,
        name: networkName,
      },
      lockKeys: deriveHarnessLockKeys(containerId),
    },
    inspected: {
      projectId,
      runId,
      database: {
        image: 'public.ecr.aws/supabase/postgres:17.12.0.002',
        containerId,
        containerName,
        running: true,
        networkId,
        serverAddress: '172.19.0.2',
        port: 5432,
        publishedPorts: [],
        persistentMounts: [],
        tmpfs: {
          '/var/lib/postgresql/data': 'rw,size=2g',
        },
        networkAliases: ['db'],
        networkIds: [networkId],
      },
      client: {
        containerId: clientContainerId,
        containerName: clientName,
        networkId,
        networkIds: [networkId],
        projectId,
        runId,
        running: true,
        publishedPorts: [],
        readOnlyRootfs: true,
        dockerSocketMounted: false,
      },
      network: {
        id: networkId,
        name: networkName,
        projectId,
        runId,
        internal: true,
        containerIds: [containerId, clientContainerId],
      },
    },
    signature: Buffer.alloc(64).toString('base64'),
  };
};

const makeInspectorKeys = () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const trustedFingerprint = crypto.createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  return { privateKey, publicKeyPem, trustedFingerprint };
};

const signManifest = (manifest, privateKey) => {
  manifest.signature = crypto.sign(null, inspectionSigningPayload(manifest), privateKey).toString('base64');
  return manifest;
};

const makeSignedManifest = (keys = makeInspectorKeys()) => {
  const manifest = signManifest(makeManifest(), keys.privateKey);
  return { manifest, keys };
};

const withTemporaryDirectory = (callback) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexa-r2-harness-test-'));
  try {
    const result = callback(directory);
    if (result && typeof result.then === 'function') {
      return result.finally(() => {
        fs.rmSync(directory, { recursive: true, force: true });
      });
    }
    fs.rmSync(directory, { recursive: true, force: true });
    return result;
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
};

const runRegistryProcess = (manifest, registryDir, fingerprint = '0'.repeat(64)) => new Promise((resolve, reject) => {
  const modulePath = path.resolve(__dirname, 'r2_image_deletion_concurrency.cjs');
  const script = `
    const harness = require(${JSON.stringify(modulePath)});
    try {
      harness.consumeAttestationNonce(
        ${JSON.stringify(manifest)},
        ${JSON.stringify(fingerprint)},
        { registryDir: ${JSON.stringify(registryDir)} },
      );
      process.exitCode = 0;
    } catch (error) {
      process.exitCode = error.code === 'HARNESS_ATTESTATION_REPLAY' ? 10 : 11;
    }
  `;
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  child.once('error', reject);
  child.once('exit', (code, signal) => {
    if (signal) reject(new Error(`Registry child exited by ${signal}`));
    else resolve(code);
  });
});

const registryFilePath = (registryDir, nonce) => path.join(
  registryDir,
  `${crypto.createHash('sha256').update(nonce).digest('hex')}.json`,
);

const fileSystemWithOverrides = (overrides) => new Proxy(fs, {
  get(target, property) {
    if (Object.prototype.hasOwnProperty.call(overrides, property)) return overrides[property];
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

test('accepts a matching IPv4 address with or without the host prefix', () => {
  assert.doesNotThrow(() => assertPostgresAddressMatches('172.19.0.2', '172.19.0.2'));
  assert.doesNotThrow(() => assertPostgresAddressMatches('172.19.0.2/32', '172.19.0.2'));
});

test('rejects invalid addresses, mismatches, and unexpected CIDR prefixes', () => {
  const invalidCases = [
    ['172.19.0.3', '172.19.0.2'],
    ['172.19.0.2/24', '172.19.0.2'],
    ['172.19.0.2/31', '172.19.0.2'],
    ['172.19.0.2/33', '172.19.0.2'],
    ['172.19.0.2/032', '172.19.0.2'],
    ['172.19.0/32', '172.19.0.2'],
    ['2001:db8::2', '172.19.0.2'],
    ['172.19.0.2', '2001:db8::2'],
    ['172.19.0.2', '172.19.0.2/32'],
    ['172.19.0.2', '172.19.0.999'],
  ];

  for (const [actual, expected] of invalidCases) {
    assert.throws(
      () => assertPostgresAddressMatches(actual, expected),
      { code: 'HARNESS_IDENTITY_MISMATCH' },
      `${actual} should not match ${expected}`,
    );
  }
});

test('accepts a complete manifest whose inspected IDs match its expected run resources', () => {
  const manifest = makeManifest();
  assert.equal(validateExecutionManifest(manifest), manifest);
});

test('rejects a manifest when inspected container identity does not match', () => {
  const manifest = makeManifest();
  manifest.inspected.database.containerId = 'd'.repeat(64);
  assert.throws(
    () => validateExecutionManifest(manifest),
    { code: 'HARNESS_MANIFEST_IDENTITY' },
  );
});

test('rejects resource ID collisions inside a manifest', () => {
  const manifest = makeManifest();
  manifest.expected.network.id = manifest.expected.database.containerId;
  manifest.inspected.network.id = manifest.expected.database.containerId;
  manifest.inspected.database.networkId = manifest.expected.database.containerId;
  assert.throws(
    () => validateExecutionManifest(manifest),
    { code: 'HARNESS_IDENTITY_COLLISION' },
  );
});

test('keeps the harness lock stable for the same database and distinct across run containers', () => {
  const firstContainerId = 'a'.repeat(64);
  const secondContainerId = 'c'.repeat(64);
  assert.deepEqual(
    deriveHarnessLockKeys(firstContainerId),
    deriveHarnessLockKeys(firstContainerId),
  );
  assert.notDeepEqual(
    deriveHarnessLockKeys(firstContainerId),
    deriveHarnessLockKeys(secondContainerId),
  );
});

test('refuses to execute until an external trust provider is integrated', () => {
  assert.throws(
    () => readExecutionManifest(),
    { code: 'HARNESS_EXTERNAL_TRUST_UNAVAILABLE' },
  );
});

test('rejects manifests with missing, extra, or invalidly typed fields', () => {
  const missingField = makeManifest();
  delete missingField.expected.client.containerId;
  assert.throws(() => validateExecutionManifest(missingField), { code: 'HARNESS_MANIFEST_SCHEMA' });

  const extraField = makeManifest();
  extraField.inspected.database.unreviewed = true;
  assert.throws(() => validateExecutionManifest(extraField), { code: 'HARNESS_MANIFEST_SCHEMA' });

  const wrongType = makeManifest();
  wrongType.inspected.database.networkIds = [42];
  assert.throws(() => validateExecutionManifest(wrongType), { code: 'HARNESS_MANIFEST_TYPE' });
});

test('rejects non-v4, non-canonical, and malformed run IDs', () => {
  for (const runId of [
    '01234567-89ab-1def-8123-456789abcdef',
    '01234567-89ab-4def-7123-456789abcdef',
    '01234567-89AB-4DEF-8123-456789ABCDEF',
    'not-a-uuid',
  ]) {
    const manifest = makeManifest();
    manifest.runId = runId;
    assert.throws(() => validateExecutionManifest(manifest), { code: 'HARNESS_MANIFEST_UUID' });
  }
});

test('rejects stale or future inspection timestamps', () => {
  const stale = makeManifest();
  stale.inspectedAt = new Date(Date.now() - (6 * 60 * 1000)).toISOString();
  assert.throws(() => validateExecutionManifest(stale), { code: 'HARNESS_MANIFEST_STALE' });

  const future = makeManifest();
  future.inspectedAt = new Date(Date.now() + (60 * 1000)).toISOString();
  assert.throws(() => validateExecutionManifest(future), { code: 'HARNESS_MANIFEST_STALE' });
});

test('verifies signatures only against the explicitly supplied key fingerprint', () => {
  const { manifest, keys } = makeSignedManifest();
  assert.equal(
    verifyInspectionSignature(manifest, keys.publicKeyPem, keys.trustedFingerprint),
    manifest,
  );
  assert.throws(
    () => verifyInspectionSignature(manifest, keys.publicKeyPem, '0'.repeat(64)),
    { code: 'HARNESS_INSPECTOR_TRUST_MISMATCH' },
  );
});

test('rejects manifests whose run ID does not bind every resource identity', () => {
  const manifest = makeManifest();
  manifest.expected.client.containerName = 'unrelated-runner';
  assert.throws(() => validateExecutionManifest(manifest), { code: 'HARNESS_MANIFEST_IDENTITY' });
});

test('rejects mismatches across every inspected run resource identity', () => {
  const mutations = [
    (manifest) => { manifest.inspected.projectId = 'other-project'; },
    (manifest) => { manifest.inspected.runId = '11234567-89ab-4def-8123-456789abcdef'; },
    (manifest) => { manifest.inspected.database.containerName = 'other-database'; },
    (manifest) => { manifest.inspected.database.networkId = 'd'.repeat(64); },
    (manifest) => { manifest.inspected.database.port = 5433; },
    (manifest) => { manifest.inspected.client.projectId = 'other-project'; },
    (manifest) => { manifest.inspected.client.runId = '11234567-89ab-4def-8123-456789abcdef'; },
    (manifest) => { manifest.inspected.network.name = 'other-network'; },
    (manifest) => { manifest.expected.database.containerId = manifest.expected.database.containerName; },
  ];
  for (const mutate of mutations) {
    const manifest = makeManifest();
    mutate(manifest);
    assert.throws(() => validateExecutionManifest(manifest));
  }
});

test('rejects changed lock keys and missing isolation properties', () => {
  const lockMismatch = makeManifest();
  lockMismatch.expected.lockKeys[0] += 1;
  assert.throws(() => validateExecutionManifest(lockMismatch), { code: 'HARNESS_MANIFEST_TYPE' });

  const exposedClient = makeManifest();
  exposedClient.inspected.client.dockerSocketMounted = true;
  assert.throws(() => validateExecutionManifest(exposedClient), { code: 'HARNESS_MANIFEST_IDENTITY' });

  const persistentDatabase = makeManifest();
  persistentDatabase.inspected.database.persistentMounts.push('/host/data:/var/lib/postgresql/data');
  assert.throws(() => validateExecutionManifest(persistentDatabase), { code: 'HARNESS_MANIFEST_IDENTITY' });
});

test('verifies a valid inspector signature and rejects a forged or untrusted manifest', () => {
  const { manifest, keys } = makeSignedManifest();
  assert.equal(
    verifyInspectionSignature(manifest, keys.publicKeyPem, keys.trustedFingerprint),
    manifest,
  );

  const forged = structuredClone(manifest);
  forged.inspected.database.serverAddress = '172.19.0.9';
  forged.expected.database.serverAddress = '172.19.0.9';
  assert.throws(
    () => verifyInspectionSignature(forged, keys.publicKeyPem, keys.trustedFingerprint),
    { code: 'HARNESS_INSPECTION_SIGNATURE_INVALID' },
  );
  assert.throws(
    () => verifyInspectionSignature(manifest, keys.publicKeyPem, '0'.repeat(64)),
    { code: 'HARNESS_INSPECTOR_TRUST_MISMATCH' },
  );
});

test('requires inspection evidence and rejects signatures from another inspector key', () => {
  const { manifest, keys } = makeSignedManifest();
  assert.throws(
    () => verifyInspectionSignature(manifest, undefined, keys.trustedFingerprint),
    { code: 'HARNESS_INSPECTION_PROOF_REQUIRED' },
  );
  const otherKeys = makeInspectorKeys();
  assert.throws(
    () => verifyInspectionSignature(manifest, otherKeys.publicKeyPem, otherKeys.trustedFingerprint),
    { code: 'HARNESS_INSPECTION_SIGNATURE_INVALID' },
  );
  assert.throws(
    () => verifyInspectionSignature(manifest, 'not-a-pem-public-key', keys.trustedFingerprint),
    { code: 'HARNESS_INSPECTOR_KEY_INVALID' },
  );
});

test('refuses execution without an independently authenticated trust provider', () => {
  assert.throws(
    () => readExecutionManifest(),
    { code: 'HARNESS_EXTERNAL_TRUST_UNAVAILABLE' },
  );
});

test('consumes an attestation nonce exactly once across process restarts', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, async () => {
  await withTemporaryDirectory(async (registryDir) => {
    const manifest = makeManifest();
    assert.equal(await runRegistryProcess(manifest, registryDir), 0);
    assert.equal(await runRegistryProcess(manifest, registryDir), 10);
  });
});

test('consumes the signed attestation only after its file and directory are synchronized', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    const { manifest, keys } = makeSignedManifest();
    const syncOrder = [];
    const trackingFileSystem = fileSystemWithOverrides({
      fsyncSync(descriptor) {
        syncOrder.push(fs.fstatSync(descriptor).isDirectory() ? 'directory' : 'file');
        fs.fsyncSync(descriptor);
      },
    });
    assert.equal(
      verifyInspectionAttestation(manifest, keys.publicKeyPem, keys.trustedFingerprint, {
        registryDir,
        fileSystem: trackingFileSystem,
      }),
      manifest,
    );
    assert.deepEqual(syncOrder, ['file', 'directory']);
  });
});

test('allows at most one concurrent process to consume the same nonce', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, async () => {
  await withTemporaryDirectory(async (registryDir) => {
    const manifest = makeManifest();
    const results = await Promise.all([
      runRegistryProcess(manifest, registryDir),
      runRegistryProcess(manifest, registryDir),
    ]);
    assert.deepEqual(results.sort((left, right) => left - right), [0, 10]);
  });
});

test('concurrent consumes never clean an existing nonce marker based on mtime', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, async () => {
  await withTemporaryDirectory(async (registryDir) => {
    const retainedManifest = makeManifest();
    const retainedPath = registryFilePath(registryDir, retainedManifest.attestationNonce);
    assert.equal(await runRegistryProcess(retainedManifest, registryDir), 0);
    const originalContents = fs.readFileSync(retainedPath, 'utf8');
    fs.utimesSync(retainedPath, new Date(0), new Date(0));

    const newManifest = makeManifest();
    const outcomes = await Promise.all([
      runRegistryProcess(newManifest, registryDir),
      runRegistryProcess(retainedManifest, registryDir),
    ]);
    assert.deepEqual(outcomes.sort((left, right) => left - right), [0, 10]);
    assert.equal(fs.readFileSync(retainedPath, 'utf8'), originalContents);
  });
});

test('fails closed on file or directory synchronization errors', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    const fileFailureManifest = makeManifest();
    const fileSyncFailure = fileSystemWithOverrides({
      fsyncSync() {
        const error = new Error('simulated file fsync failure');
        error.code = 'EIO';
        throw error;
      },
    });
    assert.throws(
      () => consumeAttestationNonce(fileFailureManifest, '0'.repeat(64), {
        registryDir,
        fileSystem: fileSyncFailure,
      }),
      { code: 'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE' },
    );

    const directoryFailureManifest = makeManifest();
    let syncCount = 0;
    const directorySyncFailure = fileSystemWithOverrides({
      fsyncSync(descriptor) {
        syncCount += 1;
        if (syncCount === 2) {
          const error = new Error('simulated directory fsync failure');
          error.code = 'EIO';
          throw error;
        }
        fs.fsyncSync(descriptor);
      },
    });
    assert.throws(
      () => consumeAttestationNonce(directoryFailureManifest, '0'.repeat(64), {
        registryDir,
        fileSystem: directorySyncFailure,
      }),
      { code: 'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE' },
    );
  });
});

test('simulated interruption during write leaves a corrupt marker that blocks reuse', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    const manifest = makeManifest();
    const interruptedFileSystem = fileSystemWithOverrides({
      writeFileSync(descriptor) {
        fs.writeFileSync(descriptor, '{"schemaVersion":', { encoding: 'utf8' });
        const error = new Error('simulated process interruption during write');
        error.code = 'EIO';
        throw error;
      },
    });
    assert.throws(
      () => consumeAttestationNonce(manifest, '0'.repeat(64), {
        registryDir,
        fileSystem: interruptedFileSystem,
      }),
      { code: 'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE' },
    );
    assert.throws(
      () => consumeAttestationNonce(manifest, '0'.repeat(64), { registryDir }),
      { code: 'HARNESS_ATTESTATION_REGISTRY_INVALID' },
    );
  });
});

test('refuses corrupt and symlink nonce entries without replacing or deleting them', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    const corruptManifest = makeManifest();
    fs.writeFileSync(registryFilePath(registryDir, corruptManifest.attestationNonce), '{', { mode: 0o600 });
    assert.throws(
      () => consumeAttestationNonce(corruptManifest, '0'.repeat(64), { registryDir }),
      { code: 'HARNESS_ATTESTATION_REGISTRY_INVALID' },
    );
    assert.equal(fs.existsSync(registryFilePath(registryDir, corruptManifest.attestationNonce)), true);

    const linkedManifest = makeManifest();
    const linkedPath = registryFilePath(registryDir, linkedManifest.attestationNonce);
    const targetPath = path.join(registryDir, 'target.json');
    fs.writeFileSync(targetPath, '{}', { mode: 0o600 });
    fs.symlinkSync(targetPath, linkedPath);
    assert.throws(
      () => consumeAttestationNonce(linkedManifest, '0'.repeat(64), { registryDir }),
      { code: 'HARNESS_ATTESTATION_REGISTRY_INVALID' },
    );
  });
});

test('rejects a symlink used as the registry directory', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    const parent = path.dirname(registryDir);
    const linkPath = path.join(parent, `registry-link-${crypto.randomUUID()}`);
    fs.symlinkSync(registryDir, linkPath, 'dir');
    try {
      assert.throws(
        () => consumeAttestationNonce(makeManifest(), '0'.repeat(64), { registryDir: linkPath }),
        { code: 'HARNESS_ATTESTATION_REGISTRY_INVALID' },
      );
    } finally {
      fs.unlinkSync(linkPath);
    }
  });
});

test('rejects a registry directory writable by group or other users', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((registryDir) => {
    fs.chmodSync(registryDir, 0o777);
    assert.throws(
      () => consumeAttestationNonce(makeManifest(), '0'.repeat(64), { registryDir }),
      { code: 'HARNESS_ATTESTATION_REGISTRY_INVALID' },
    );
  });
});

test('fails closed when the persistent registry directory is missing', {
  skip: !LINUX_REGISTRY_AVAILABLE,
}, () => {
  withTemporaryDirectory((parent) => {
    const missingDir = path.join(parent, 'missing-registry');
    assert.throws(
      () => consumeAttestationNonce(makeManifest(), '0'.repeat(64), { registryDir: missingDir }),
      { code: 'HARNESS_ATTESTATION_REGISTRY_UNAVAILABLE' },
    );
  });
});

test('refuses nonce persistence on platforms without demonstrated Linux durability', {
  skip: LINUX_REGISTRY_AVAILABLE,
}, () => {
  const manifest = makeManifest();
  assert.throws(
    () => consumeAttestationNonce(manifest, '0'.repeat(64), { registryDir: os.tmpdir() }),
    { code: 'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE' },
  );
});

test('parses only a signed manifest with the trusted inspector key', () => {
  const { manifest, keys } = makeSignedManifest();
  const contents = JSON.stringify(manifest);
  assert.deepEqual(
    parseAndVerifyExecutionManifest(contents, keys.publicKeyPem, keys.trustedFingerprint),
    manifest,
  );
  assert.throws(
    () => parseAndVerifyExecutionManifest('{', keys.publicKeyPem, keys.trustedFingerprint),
    { code: 'HARNESS_MANIFEST_JSON' },
  );
});

test('reads only a regular, non-shared file through a single verified descriptor', () => {
  withTemporaryDirectory((directory) => {
    const filePath = path.join(directory, 'input.json');
    fs.writeFileSync(filePath, '{"ok":true}', { mode: 0o600 });
    if (process.platform !== 'linux') {
      assert.throws(
        () => readVerifiedFileOnce(filePath, 'test input', 32),
        { code: 'HARNESS_INPUT_FILE_INVALID' },
      );
      assert.throws(
        () => readVerifiedFileOnce(path.join(directory, '.'), 'directory', 32),
        { code: 'HARNESS_INPUT_FILE_INVALID' },
      );
      assert.throws(
        () => readVerifiedFileOnce('relative.json', 'relative input', 32),
        { code: 'HARNESS_INPUT_PATH_INVALID' },
      );
      return;
    }
    assert.equal(readVerifiedFileOnce(filePath, 'test input', 32), '{"ok":true}');
    assert.throws(
      () => readVerifiedFileOnce(path.join(directory, '.'), 'directory', 32),
      { code: 'HARNESS_INPUT_FILE_INVALID' },
    );
    assert.throws(
      () => readVerifiedFileOnce('relative.json', 'relative input', 32),
      { code: 'HARNESS_INPUT_PATH_INVALID' },
    );
  });
});

test('rejects symlink inputs where the operating system permits creating them', (t) => {
  withTemporaryDirectory((directory) => {
    const filePath = path.join(directory, 'input.json');
    const linkPath = path.join(directory, 'input-link.json');
    fs.writeFileSync(filePath, '{"ok":true}', { mode: 0o600 });
    try {
      fs.symlinkSync(filePath, linkPath);
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('symlink creation is not permitted by this Windows environment');
        return;
      }
      throw error;
    }
    assert.throws(
      () => readVerifiedFileOnce(linkPath, 'linked input', 32),
      { code: 'HARNESS_INPUT_FILE_INVALID' },
    );
  });
});

test('accepts only a PostgreSQL URI matching the signed host, port, user, and database', () => {
  const expected = makeManifest().expected.database;
  assert.deepEqual(
    parseConnectionUri(
      `postgres://postgres@${expected.host}:${expected.port}/${expected.name}`,
      expected,
    ),
    {
      host: expected.host,
      port: expected.port,
      database: expected.name,
      user: 'postgres',
    },
  );
  const invalidUris = [
    `postgres://postgres:secret@${expected.host}:${expected.port}/${expected.name}`,
    `postgres://postgres@other:${expected.port}/${expected.name}`,
    `postgres://postgres@${expected.host}:5433/${expected.name}`,
    `postgres://postgres@${expected.host}:${expected.port}/other`,
    `postgres://authenticated@${expected.host}:${expected.port}/${expected.name}`,
    `postgres://postgres@${expected.host}:${expected.port}/${expected.name}?sslmode=disable`,
  ];
  for (const uri of invalidUris) {
    assert.throws(() => parseConnectionUri(uri, expected), { code: 'HARNESS_CONNECTION_REJECTED' });
  }
});

test('refuses cleanup when the live database identity differs from the manifest', () => {
  const manifest = makeManifest();
  assert.throws(
    () => assertCleanupTargetIdentity(manifest, {
      database_name: manifest.expected.database.name,
      current_role: 'postgres',
      session_role: 'postgres',
      server_address: '172.19.0.3',
      server_port: manifest.expected.database.port,
    }),
    { code: 'HARNESS_CLEANUP_REFUSED' },
  );
});

test('refuses cleanup for every incomplete or mismatched live identity', () => {
  const manifest = makeManifest();
  const actual = {
    database_name: manifest.expected.database.name,
    current_role: 'postgres',
    session_role: 'postgres',
    server_address: manifest.expected.database.serverAddress,
    server_port: manifest.expected.database.port,
  };
  for (const [field, value] of [
    ['database_name', 'another_database'],
    ['current_role', 'authenticated'],
    ['session_role', 'authenticated'],
    ['server_address', null],
    ['server_port', manifest.expected.database.port + 1],
  ]) {
    assert.throws(
      () => assertCleanupTargetIdentity(manifest, { ...actual, [field]: value }),
      { code: 'HARNESS_CLEANUP_REFUSED' },
      `cleanup must be refused when ${field} differs`,
    );
  }
});

test('rolls back failed cleanup and reports rollback failures without hiding either error', async () => {
  const calls = [];
  const cleanupError = new Error('fixture delete failed');
  const client = {
    async query(statement) {
      calls.push(statement);
      if (statement === 'ROLLBACK') throw new Error('rollback failed');
    },
  };
  await assert.rejects(
    runCleanupTransaction(client, async () => {
      throw cleanupError;
    }),
    (error) => error instanceof AggregateError
      && error.errors[0] === cleanupError
      && error.errors[1].message === 'rollback failed',
  );
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK']);
});

test('rejects overlapping harness calls in the same process and releases the gate afterward', async () => {
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let signalStarted;
  const started = new Promise((resolve) => {
    signalStarted = resolve;
  });
  const gate = createSingleRunGate(async () => {
    signalStarted();
    await firstStarted;
    return 'complete';
  });

  const first = gate();
  await started;
  await assert.rejects(gate(), { code: 'HARNESS_RUN_COLLISION' });
  releaseFirst();
  assert.equal(await first, 'complete');
  assert.equal(await gate(), 'complete');
});
