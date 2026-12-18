'use strict';

const assert = require('node:assert/strict');
const {
  createHash,
  createPublicKey,
  randomUUID,
  verify: verifySignature,
} = require('node:crypto');
const fs = require('node:fs');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const { Client } = require('pg');

const EXISTING_STACK_ID = 'nexastrike-auth-user-id-test';
const ATTESTATION_REGISTRY_DIR = '/var/lib/nexa-r2-concurrency/attestations';
const MAX_PUBLIC_KEY_BYTES = 4096;
const MAX_INSPECTION_AGE_MS = 5 * 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 5000;
const LOCK_POLL_INTERVAL_MS = 25;

const createdUsers = [];
const createdUrls = [];
const createdLegacyRequests = [];
const createdLoginRoles = [];

const delay = (milliseconds) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

const taggedError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const deriveHarnessLockKeys = (databaseContainerId) => {
  const digest = createHash('sha256')
    .update(`nexa-r2-concurrency:${databaseContainerId}`)
    .digest();
  const keys = [digest.readInt32BE(0), digest.readInt32BE(4)];
  if (keys[0] === 0 && keys[1] === 0) keys[1] = 1;
  return keys;
};

const isRecord = (value) => value !== null
  && typeof value === 'object'
  && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;

const assertExactKeys = (value, expectedKeys, label) => {
  if (!isRecord(value)) {
    throw taggedError('HARNESS_MANIFEST_TYPE', `${label} must be an object`);
  }
  const actualKeys = Object.keys(value).sort();
  const wantedKeys = [...expectedKeys].sort();
  if (actualKeys.length !== wantedKeys.length
    || actualKeys.some((key, index) => key !== wantedKeys[index])) {
    throw taggedError(
      'HARNESS_MANIFEST_SCHEMA',
      `${label} must contain exactly these fields: ${wantedKeys.join(', ')}`,
    );
  }
};

const assertStringFields = (value, fields, label) => {
  for (const field of fields) {
    if (typeof value[field] !== 'string' || value[field].length === 0) {
      throw taggedError('HARNESS_MANIFEST_TYPE', `${label}.${field} must be a non-empty string`);
    }
  }
};

const assertStringArray = (value, label) => {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw taggedError('HARNESS_MANIFEST_TYPE', `${label} must be an array of strings`);
  }
};

const isDockerId = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

const isUuidV4 = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

const isAttestorId = (value) => typeof value === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(value);

const isDnsName = (value) => typeof value === 'string'
  && value.length <= 253
  && value.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));

const isPrivateIPv4 = (address) => {
  if (!isIPv4(address)) return false;
  const octets = address.split('.').map(Number);
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
};

const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`,
    ).join(',')}}`;
  }
  return JSON.stringify(value);
};

const inspectionSigningPayload = (manifest) => {
  const { signature, ...unsignedManifest } = manifest;
  return Buffer.from(canonicalJson(unsignedManifest), 'utf8');
};

const validateExecutionManifest = (manifest) => {
  assertExactKeys(
    manifest,
    ['schemaVersion', 'runId', 'attestorId', 'attestationNonce', 'inspectedAt', 'expected', 'inspected', 'signature'],
    'manifest',
  );
  if (manifest.schemaVersion !== 2) {
    throw taggedError('HARNESS_MANIFEST_SCHEMA', 'Execution manifest schemaVersion must be 2');
  }
  if (!isUuidV4(manifest.runId)) {
    throw taggedError('HARNESS_MANIFEST_UUID', 'runId must be a canonical lowercase RFC 4122 UUIDv4');
  }
  if (!isAttestorId(manifest.attestorId)) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'attestorId must be a canonical orchestrator identifier');
  }
  if (!isUuidV4(manifest.attestationNonce)) {
    throw taggedError('HARNESS_MANIFEST_UUID', 'attestationNonce must be a canonical lowercase RFC 4122 UUIDv4');
  }
  const inspectedAtMs = typeof manifest.inspectedAt === 'string'
    ? Date.parse(manifest.inspectedAt)
    : Number.NaN;
  if (typeof manifest.inspectedAt !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(manifest.inspectedAt)
    || !Number.isFinite(inspectedAtMs)
    || new Date(inspectedAtMs).toISOString() !== manifest.inspectedAt) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'inspectedAt must be a canonical UTC ISO timestamp');
  }
  const inspectionAge = Date.now() - inspectedAtMs;
  if (inspectionAge < -30000 || inspectionAge > MAX_INSPECTION_AGE_MS) {
    throw taggedError('HARNESS_MANIFEST_STALE', 'Docker inspection proof is stale or from the future');
  }
  assertExactKeys(manifest.expected, ['projectId', 'database', 'client', 'network', 'lockKeys'], 'expected');
  assertExactKeys(
    manifest.expected.database,
    ['name', 'containerId', 'containerName', 'host', 'port', 'serverAddress', 'passwordFile'],
    'expected.database',
  );
  assertExactKeys(manifest.expected.client, ['containerId', 'containerName'], 'expected.client');
  assertExactKeys(manifest.expected.network, ['id', 'name'], 'expected.network');
  assertExactKeys(manifest.inspected, ['projectId', 'runId', 'database', 'client', 'network'], 'inspected');
  assertExactKeys(
    manifest.inspected.database,
    [
      'image', 'containerId', 'containerName', 'running', 'networkId', 'serverAddress',
      'port', 'publishedPorts', 'persistentMounts', 'tmpfs', 'networkAliases', 'networkIds',
    ],
    'inspected.database',
  );
  assertExactKeys(
    manifest.inspected.client,
    [
      'containerId', 'containerName', 'networkId', 'networkIds', 'projectId', 'runId',
      'running', 'publishedPorts', 'readOnlyRootfs', 'dockerSocketMounted',
    ],
    'inspected.client',
  );
  assertExactKeys(
    manifest.inspected.network,
    ['id', 'name', 'projectId', 'runId', 'internal', 'containerIds'],
    'inspected.network',
  );
  assertExactKeys(manifest.inspected.database.tmpfs, ['/var/lib/postgresql/data'], 'inspected.database.tmpfs');

  assertStringFields(manifest.expected, ['projectId'], 'expected');
  assertStringFields(
    manifest.expected.database,
    ['name', 'containerId', 'containerName', 'host', 'serverAddress', 'passwordFile'],
    'expected.database',
  );
  assertStringFields(manifest.expected.client, ['containerId', 'containerName'], 'expected.client');
  assertStringFields(manifest.expected.network, ['id', 'name'], 'expected.network');
  assertStringFields(manifest.inspected, ['projectId', 'runId'], 'inspected');
  assertStringFields(
    manifest.inspected.database,
    ['image', 'containerId', 'containerName', 'networkId', 'serverAddress'],
    'inspected.database',
  );
  assertStringFields(
    manifest.inspected.client,
    ['containerId', 'containerName', 'networkId', 'projectId', 'runId'],
    'inspected.client',
  );
  assertStringFields(manifest.inspected.network, ['id', 'name', 'projectId', 'runId'], 'inspected.network');

  const expected = manifest.expected;
  const inspected = manifest.inspected;
  const database = expected.database;
  const client = expected.client;
  const network = expected.network;
  const compactRunId = manifest.runId.replaceAll('-', '');
  const expectedProjectId = `nexa-r2-${compactRunId}`;
  const databaseContainerName = `supabase_db_${expectedProjectId}`;
  const clientContainerName = `nexa-r2-${compactRunId}-runner`;
  const networkName = `nexa-r2-${compactRunId}-net`;
  const databaseName = `nexa_r2_concurrency_${compactRunId}`;

  if (expected.projectId !== expectedProjectId
    || database.name !== databaseName
    || database.containerName !== databaseContainerName
    || client.containerName !== clientContainerName
    || network.name !== networkName) {
    throw taggedError(
      'HARNESS_MANIFEST_IDENTITY',
      'Run ID does not match the project, database, container, or network names',
    );
  }
  if ([expected.projectId, database.containerName, client.containerName, network.name]
    .some((value) => value.toLowerCase().includes(EXISTING_STACK_ID))) {
    throw taggedError('HARNESS_MANIFEST_IDENTITY', `Refusing the existing ${EXISTING_STACK_ID} stack`);
  }

  const ids = [database.containerId, client.containerId, network.id];
  if (ids.some((id) => !isDockerId(id))) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Docker IDs must be full lowercase 64-character IDs');
  }
  if (new Set(ids).size !== ids.length) {
    throw taggedError('HARNESS_IDENTITY_COLLISION', 'Database, client, and network Docker IDs must be distinct');
  }
  if (!isDnsName(database.host) || isIPv4(database.host)) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Database host must be a lowercase DNS alias, not an IP');
  }
  if (!Number.isInteger(database.port) || database.port < 1 || database.port > 65535
    || typeof inspected.database.port !== 'number'
    || !Number.isInteger(inspected.database.port)) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Database port must be an integer TCP port');
  }
  if (!isPrivateIPv4(database.serverAddress)) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Database serverAddress must be a private IPv4 address');
  }
  if (!Array.isArray(expected.lockKeys)
    || expected.lockKeys.length !== 2
    || expected.lockKeys.some((key) => !Number.isInteger(key) || key < -2147483648 || key > 2147483647)
    || expected.lockKeys.some((key, index) => key !== deriveHarnessLockKeys(database.containerId)[index])) {
    throw taggedError(
      'HARNESS_MANIFEST_TYPE',
      'lockKeys must be the deterministic signed 32-bit keys for the database container ID',
    );
  }
  if (typeof inspected.database.running !== 'boolean'
    || typeof inspected.client.running !== 'boolean'
    || typeof inspected.client.readOnlyRootfs !== 'boolean'
    || typeof inspected.client.dockerSocketMounted !== 'boolean'
    || !Array.isArray(inspected.database.publishedPorts)
    || !Array.isArray(inspected.database.persistentMounts)
    || !Array.isArray(inspected.database.networkAliases)
    || !Array.isArray(inspected.database.networkIds)
    || !Array.isArray(inspected.client.networkIds)
    || !Array.isArray(inspected.client.publishedPorts)
    || !Array.isArray(inspected.network.containerIds)
    || typeof inspected.network.internal !== 'boolean'
    || typeof inspected.database.tmpfs['/var/lib/postgresql/data'] !== 'string') {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Docker inspection fields have invalid types');
  }
  assertStringArray(inspected.database.networkAliases, 'inspected.database.networkAliases');
  assertStringArray(inspected.database.networkIds, 'inspected.database.networkIds');
  assertStringArray(inspected.client.networkIds, 'inspected.client.networkIds');
  assertStringArray(inspected.network.containerIds, 'inspected.network.containerIds');
  if (inspected.database.networkIds.some((id) => !isDockerId(id))
    || inspected.client.networkIds.some((id) => !isDockerId(id))
    || inspected.network.containerIds.some((id) => !isDockerId(id))) {
    throw taggedError('HARNESS_MANIFEST_TYPE', 'Inspected Docker ID arrays must contain full lowercase IDs');
  }

  const inspectedPairs = [
    [inspected.projectId, expected.projectId, 'project ID'],
    [inspected.runId, manifest.runId, 'run ID'],
    [inspected.database.containerId, database.containerId, 'database container ID'],
    [inspected.database.containerName, database.containerName, 'database container name'],
    [inspected.database.networkId, network.id, 'database network ID'],
    [inspected.database.serverAddress, database.serverAddress, 'database server address'],
    [inspected.database.port, database.port, 'database port'],
    [inspected.database.image, 'public.ecr.aws/supabase/postgres:17.12.0.002', 'database image'],
    [inspected.client.containerId, client.containerId, 'client container ID'],
    [inspected.client.containerName, client.containerName, 'client container name'],
    [inspected.client.networkId, network.id, 'client network ID'],
    [inspected.client.projectId, expected.projectId, 'client project ID'],
    [inspected.client.runId, manifest.runId, 'client run ID'],
    [inspected.network.id, network.id, 'network ID'],
    [inspected.network.name, network.name, 'network name'],
    [inspected.network.projectId, expected.projectId, 'network project ID'],
    [inspected.network.runId, manifest.runId, 'network run ID'],
  ];
  for (const [actual, wanted, label] of inspectedPairs) {
    if (actual !== wanted) {
      throw taggedError('HARNESS_MANIFEST_IDENTITY', `Inspected ${label} does not match the expected value`);
    }
  }
  if (inspected.database.running !== true
    || inspected.client.running !== true
    || inspected.network.internal !== true
    || inspected.client.readOnlyRootfs !== true
    || inspected.client.dockerSocketMounted !== false
    || inspected.database.publishedPorts.length !== 0
    || inspected.client.publishedPorts.length !== 0
    || inspected.database.persistentMounts.length !== 0
    || !inspected.database.networkAliases.includes(database.host)
    || inspected.database.networkIds.length !== 1
    || inspected.database.networkIds[0] !== network.id
    || inspected.client.networkIds.length !== 1
    || inspected.client.networkIds[0] !== network.id
    || !/(?:^|,)rw(?:,|$)/.test(inspected.database.tmpfs['/var/lib/postgresql/data'])
    || inspected.network.containerIds.length !== 2
    || !inspected.network.containerIds.includes(database.containerId)
    || !inspected.network.containerIds.includes(client.containerId)) {
    throw taggedError('HARNESS_MANIFEST_IDENTITY', 'Inspected Docker isolation properties do not match policy');
  }

  if (!isPrivateIPv4(inspected.database.serverAddress)) {
    throw taggedError('HARNESS_MANIFEST_IDENTITY', 'Inspected DB address is not private IPv4');
  }
  if (expected.lockKeys.some(
    (key, index) => key !== deriveHarnessLockKeys(inspected.database.containerId)[index],
  )) {
    throw taggedError('HARNESS_MANIFEST_IDENTITY', 'Lock keys do not belong to the inspected DB container');
  }

  const signatureBytes = typeof manifest.signature === 'string'
    ? Buffer.from(manifest.signature, 'base64')
    : Buffer.alloc(0);
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== manifest.signature) {
    throw taggedError('HARNESS_MANIFEST_SIGNATURE', 'Manifest signature must be canonical Ed25519 base64');
  }

  const secretPath = database.passwordFile;
  if (secretPath !== '/run/secrets/postgres_password') {
    throw taggedError('HARNESS_MANIFEST_IDENTITY', 'PostgreSQL password must use the isolated secret mount path');
  }
  return manifest;
};

const verifyInspectionSignature = (manifest, publicKeyPem, trustedFingerprint) => {
  if (typeof publicKeyPem !== 'string'
    || typeof trustedFingerprint !== 'string'
    || !/^[0-9a-f]{64}$/.test(trustedFingerprint)) {
    throw taggedError(
      'HARNESS_INSPECTION_PROOF_REQUIRED',
      'An independently approved Ed25519 public-key fingerprint is required',
    );
  }
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n[^\r\n]+(?:\r?\n[^\r\n]+)*\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(publicKeyPem)) {
    throw taggedError(
      'HARNESS_INSPECTOR_KEY_INVALID',
      'Inspector public key must be an exact PEM SPKI public-key block',
    );
  }
  validateExecutionManifest(manifest);

  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch (error) {
    throw taggedError('HARNESS_INSPECTOR_KEY_INVALID', `Inspector public key could not be parsed (${error.code || 'invalid key'})`);
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw taggedError('HARNESS_INSPECTOR_KEY_INVALID', 'Inspector trust key must be Ed25519');
  }
  const actualFingerprint = createHash('sha256')
    .update(publicKey.export({ format: 'der', type: 'spki' }))
    .digest('hex');
  if (actualFingerprint !== trustedFingerprint) {
    throw taggedError('HARNESS_INSPECTOR_TRUST_MISMATCH', 'Inspector key does not match the independently approved fingerprint');
  }
  const valid = verifySignature(
    null,
    inspectionSigningPayload(manifest),
    publicKey,
    Buffer.from(manifest.signature, 'base64'),
  );
  if (!valid) {
    throw taggedError('HARNESS_INSPECTION_SIGNATURE_INVALID', 'Manifest was not signed by the approved inspector key');
  }
  return manifest;
};

const getAttestationRegistryDir = (registryDir = ATTESTATION_REGISTRY_DIR) => {
  if (typeof registryDir !== 'string'
    || !path.isAbsolute(registryDir)
    || path.normalize(registryDir) !== registryDir) {
    throw taggedError(
      'HARNESS_ATTESTATION_REGISTRY_INVALID',
      'Attestation nonce registry path must be absolute and normalized',
    );
  }
  return registryDir;
};

const registryError = (code, message, cause) => {
  const error = taggedError(code, `${message} (${cause.code || cause.message || 'unknown error'})`);
  error.cause = cause;
  return error;
};

const assertLinuxRegistrySupport = (fileSystem) => {
  if (process.platform !== 'linux'
    || !fileSystem.constants.O_NOFOLLOW
    || !fileSystem.constants.O_DIRECTORY
    || typeof process.getuid !== 'function') {
    throw taggedError(
      'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE',
      'Persistent nonce consumption requires Linux O_NOFOLLOW, O_DIRECTORY, process ownership, and directory fsync',
    );
  }
};

const openRegistryDirectory = (registryDir, fileSystem = fs) => {
  assertLinuxRegistrySupport(fileSystem);
  let pathStat;
  let descriptor;
  try {
    pathStat = fileSystem.lstatSync(registryDir, { bigint: true });
  } catch (error) {
    throw registryError('HARNESS_ATTESTATION_REGISTRY_UNAVAILABLE', 'Nonce registry directory is unavailable', error);
  }
  if (!pathStat.isDirectory()
    || pathStat.uid !== BigInt(process.getuid())
    || (pathStat.mode & 0o022n) !== 0n) {
    throw taggedError(
      'HARNESS_ATTESTATION_REGISTRY_INVALID',
      'Nonce registry must be a real directory owned by the harness UID and not group/world writable',
    );
  }
  try {
    descriptor = fileSystem.openSync(
      registryDir,
      fileSystem.constants.O_RDONLY
        | fileSystem.constants.O_DIRECTORY
        | fileSystem.constants.O_NOFOLLOW,
    );
    const openedStat = fileSystem.fstatSync(descriptor, { bigint: true });
    const currentPathStat = fileSystem.lstatSync(registryDir, { bigint: true });
    if (!openedStat.isDirectory()
      || openedStat.dev !== pathStat.dev
      || openedStat.ino !== pathStat.ino
      || currentPathStat.dev !== pathStat.dev
      || currentPathStat.ino !== pathStat.ino) {
      throw taggedError(
        'HARNESS_ATTESTATION_REGISTRY_INVALID',
        'Nonce registry directory changed while being opened',
      );
    }
    const descriptorPath = `/proc/self/fd/${descriptor}`;
    const procStat = fileSystem.statSync(descriptorPath, { bigint: true });
    if (!procStat.isDirectory()
      || procStat.dev !== pathStat.dev
      || procStat.ino !== pathStat.ino) {
      throw taggedError(
        'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE',
        'Could not anchor registry operations to the opened directory descriptor',
      );
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fileSystem.closeSync(descriptor);
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          'Nonce registry directory validation failed and its descriptor could not be closed',
        );
      }
    }
    if (error.code?.startsWith('HARNESS_')) throw error;
    throw registryError('HARNESS_ATTESTATION_REGISTRY_UNAVAILABLE', 'Could not safely open nonce registry directory', error);
  }
  return {
    descriptor,
    descriptorPath: `/proc/self/fd/${descriptor}`,
    path: registryDir,
    stat: pathStat,
  };
};

const closeRegistryDirectory = (registry, fileSystem = fs) => {
  if (registry?.descriptor !== undefined) {
    fileSystem.closeSync(registry.descriptor);
  }
};

const syncRegistryDirectory = (registry, fileSystem = fs) => {
  assertLinuxRegistrySupport(fileSystem);
  try {
    fileSystem.fsyncSync(registry.descriptor);
    const currentPathStat = fileSystem.lstatSync(registry.path, { bigint: true });
    const openedStat = fileSystem.fstatSync(registry.descriptor, { bigint: true });
    if (!currentPathStat.isDirectory()
      || currentPathStat.dev !== registry.stat.dev
      || currentPathStat.ino !== registry.stat.ino
      || openedStat.dev !== registry.stat.dev
      || openedStat.ino !== registry.stat.ino) {
      throw taggedError(
        'HARNESS_ATTESTATION_REGISTRY_INVALID',
        'Nonce registry path changed before directory synchronization completed',
      );
    }
  } catch (error) {
    if (error.code?.startsWith('HARNESS_')) throw error;
    throw registryError(
      'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE',
      'Could not durably synchronize nonce registry directory',
      error,
    );
  }
};

const registryEntryPayload = (manifest, trustedFingerprint) => ({
  schemaVersion: 1,
  runId: manifest.runId,
  attestorId: manifest.attestorId,
  attestationNonce: manifest.attestationNonce,
  trustedFingerprint,
  consumedAt: new Date().toISOString(),
});

const validateRegistryEntry = (contents, expectedNonce, expectedPath) => {
  let entry;
  try {
    entry = JSON.parse(contents);
  } catch (error) {
    throw registryError('HARNESS_ATTESTATION_REGISTRY_INVALID', 'Nonce registry entry is not valid JSON', error);
  }
  const expectedKeys = [
    'attestationNonce',
    'attestorId',
    'consumedAt',
    'runId',
    'schemaVersion',
    'trustedFingerprint',
  ];
  if (!isRecord(entry)
    || Object.keys(entry).sort().join(',') !== [...expectedKeys].sort().join(',')
    || entry.schemaVersion !== 1
    || !isUuidV4(entry.runId)
    || !isAttestorId(entry.attestorId)
    || !isUuidV4(entry.attestationNonce)
    || entry.attestationNonce !== expectedNonce
    || path.basename(expectedPath) !== `${createHash('sha256').update(entry.attestationNonce).digest('hex')}.json`
    || typeof entry.trustedFingerprint !== 'string'
    || !/^[0-9a-f]{64}$/.test(entry.trustedFingerprint)
    || typeof entry.consumedAt !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.consumedAt)
    || !Number.isFinite(Date.parse(entry.consumedAt))
    || new Date(Date.parse(entry.consumedAt)).toISOString() !== entry.consumedAt
    || Date.parse(entry.consumedAt) > Date.now() + 30000) {
    throw taggedError(
      'HARNESS_ATTESTATION_REGISTRY_INVALID',
      'Nonce registry entry has an invalid schema, identity, nonce, fingerprint, or timestamp',
    );
  }
  return entry;
};

const readRegistryEntry = (entryPath, expectedNonce, fileSystem = fs) => {
  let pathStat;
  let descriptor;
  try {
    pathStat = fileSystem.lstatSync(entryPath, { bigint: true });
    if (!pathStat.isFile()
      || pathStat.nlink !== 1n
      || pathStat.uid !== BigInt(process.getuid())
      || (pathStat.mode & 0o022n) !== 0n
      || pathStat.size < 1n
      || pathStat.size > 4096n) {
      throw taggedError(
        'HARNESS_ATTESTATION_REGISTRY_INVALID',
        'Nonce registry entry is not a private regular file',
      );
    }
    descriptor = fileSystem.openSync(
      entryPath,
      fileSystem.constants.O_RDONLY | fileSystem.constants.O_NOFOLLOW,
    );
    const before = fileSystem.fstatSync(descriptor, { bigint: true });
    if (!before.isFile()
      || before.dev !== pathStat.dev
      || before.ino !== pathStat.ino
      || before.nlink !== 1n
      || before.size !== pathStat.size) {
      throw taggedError(
        'HARNESS_ATTESTATION_REGISTRY_INVALID',
        'Nonce registry entry changed while being opened',
      );
    }
    const contents = fileSystem.readFileSync(descriptor, 'utf8');
    const after = fileSystem.fstatSync(descriptor, { bigint: true });
    if (after.dev !== before.dev
      || after.ino !== before.ino
      || after.size !== before.size
      || BigInt(Buffer.byteLength(contents, 'utf8')) !== after.size) {
      throw taggedError(
        'HARNESS_ATTESTATION_REGISTRY_INVALID',
        'Nonce registry entry changed while being read',
      );
    }
    return validateRegistryEntry(contents, expectedNonce, entryPath);
  } catch (error) {
    if (error.code?.startsWith('HARNESS_')) throw error;
    throw registryError('HARNESS_ATTESTATION_REGISTRY_INVALID', 'Could not safely read nonce registry entry', error);
  } finally {
    if (descriptor !== undefined) fileSystem.closeSync(descriptor);
  }
};

// Entries are permanent here; garbage collection requires exclusive external maintenance.
const consumeAttestationNonce = (
  manifest,
  trustedFingerprint,
  { registryDir = ATTESTATION_REGISTRY_DIR, fileSystem = fs } = {},
) => {
  const resolvedRegistryDir = getAttestationRegistryDir(registryDir);
  const registry = openRegistryDirectory(resolvedRegistryDir, fileSystem);
  if (!isUuidV4(manifest?.runId)
    || !isAttestorId(manifest?.attestorId)
    || !isUuidV4(manifest?.attestationNonce)
    || typeof trustedFingerprint !== 'string'
    || !/^[0-9a-f]{64}$/.test(trustedFingerprint)) {
    closeRegistryDirectory(registry, fileSystem);
    throw taggedError(
      'HARNESS_ATTESTATION_REGISTRY_INVALID',
      'Cannot consume a nonce without valid run, attestor, nonce, and trust-anchor identities',
    );
  }

  const nonceKey = createHash('sha256')
    .update(manifest.attestationNonce)
    .digest('hex');
  const entryPath = path.join(registry.descriptorPath, `${nonceKey}.json`);
  let operationError;
  try {
    let descriptor;
    try {
      descriptor = fileSystem.openSync(
        entryPath,
        fileSystem.constants.O_WRONLY
          | fileSystem.constants.O_CREAT
          | fileSystem.constants.O_EXCL
          | fileSystem.constants.O_NOFOLLOW,
        0o600,
      );
      const createdStat = fileSystem.fstatSync(descriptor, { bigint: true });
      if (!createdStat.isFile()
        || createdStat.nlink !== 1n
        || createdStat.uid !== BigInt(process.getuid())
        || (createdStat.mode & 0o022n) !== 0n) {
        throw taggedError(
          'HARNESS_ATTESTATION_REGISTRY_INVALID',
          'New nonce registry entry does not have the expected private file identity',
        );
      }
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fileSystem.closeSync(descriptor);
        } catch (closeError) {
          throw new AggregateError(
            [error, closeError],
            'Nonce registry entry creation failed and its descriptor could not be closed',
          );
        }
      }
      if (error.code?.startsWith('HARNESS_')) throw error;
      if (error.code === 'EEXIST') {
        readRegistryEntry(entryPath, manifest.attestationNonce, fileSystem);
        throw taggedError(
          'HARNESS_ATTESTATION_REPLAY',
          'Attestation nonce has already been consumed in the persistent registry',
        );
      }
      throw registryError(
        'HARNESS_ATTESTATION_REGISTRY_UNAVAILABLE',
        'Could not atomically create nonce registry entry',
        error,
      );
    }

    let failure;
    try {
      const payload = registryEntryPayload(manifest, trustedFingerprint);
      fileSystem.writeFileSync(descriptor, canonicalJson(payload), { encoding: 'utf8' });
      fileSystem.fsyncSync(descriptor);
    } catch (error) {
      failure = error;
    } finally {
      try {
        fileSystem.closeSync(descriptor);
      } catch (error) {
        failure = failure
          ? new AggregateError([failure, error], 'Nonce write and close both failed')
          : error;
      }
    }
    if (failure) {
      if (failure.code?.startsWith('HARNESS_')) throw failure;
      throw registryError(
        'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE',
        'Could not write and synchronize nonce registry entry; refusing execution',
        failure,
      );
    }
    syncRegistryDirectory(registry, fileSystem);
  } catch (error) {
    operationError = error;
  }

  try {
    closeRegistryDirectory(registry, fileSystem);
  } catch (closeError) {
    operationError = operationError
      ? new AggregateError([operationError, closeError], 'Nonce registry operation and directory close both failed')
      : registryError(
        'HARNESS_ATTESTATION_DURABILITY_UNAVAILABLE',
        'Could not close nonce registry directory after synchronization',
        closeError,
      );
  }
  if (operationError) throw operationError;
};

const verifyInspectionAttestation = (
  manifest,
  publicKeyPem,
  trustedFingerprint,
  registryOptions,
) => {
  verifyInspectionSignature(manifest, publicKeyPem, trustedFingerprint);
  consumeAttestationNonce(manifest, trustedFingerprint, registryOptions);
  return manifest;
};

const readVerifiedFileOnce = (filePath, label, maxBytes) => {
  if (typeof filePath !== 'string'
    || !path.isAbsolute(filePath)
    || path.normalize(filePath) !== filePath) {
    throw taggedError('HARNESS_INPUT_PATH_INVALID', `${label} path must be absolute and normalized`);
  }

  let descriptor;
  try {
    if (process.platform !== 'linux' || !fs.constants.O_NOFOLLOW) {
      throw taggedError(
        'HARNESS_INPUT_FILE_INVALID',
        'Verified secret and manifest reads require Linux O_NOFOLLOW support',
      );
    }
    const pathStat = fs.lstatSync(filePath, { bigint: true });
    if (!pathStat.isFile()
      || pathStat.nlink !== 1n
      || pathStat.size < 1n
      || pathStat.size > BigInt(maxBytes)
      || (process.platform !== 'win32' && (pathStat.mode & 0o022n) !== 0n)) {
      throw taggedError('HARNESS_INPUT_FILE_INVALID', `${label} must be a small, regular, non-shared, non-writable file`);
    }
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
    descriptor = fs.openSync(filePath, flags);
    const before = fs.fstatSync(descriptor, { bigint: true });
    if (!before.isFile()
      || before.dev !== pathStat.dev
      || before.ino !== pathStat.ino
      || before.nlink !== 1n
      || before.size !== pathStat.size
      || before.mtimeNs !== pathStat.mtimeNs
      || before.ctimeNs !== pathStat.ctimeNs) {
      throw taggedError('HARNESS_INPUT_FILE_CHANGED', `${label} changed identity while being opened`);
    }
    const contents = fs.readFileSync(descriptor);
    const after = fs.fstatSync(descriptor, { bigint: true });
    if (after.dev !== before.dev
      || after.ino !== before.ino
      || after.size !== before.size
      || after.mtimeNs !== before.mtimeNs
      || after.ctimeNs !== before.ctimeNs
      || BigInt(contents.length) !== after.size
      || contents.length > maxBytes) {
      throw taggedError('HARNESS_INPUT_FILE_CHANGED', `${label} changed during its single read`);
    }
    return contents.toString('utf8');
  } catch (error) {
    if (error.code?.startsWith('HARNESS_')) throw error;
    throw taggedError('HARNESS_INPUT_FILE_INVALID', `${label} could not be safely read (${error.code || 'unknown error'})`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
};

const readExecutionManifest = () => {
  throw taggedError(
    'HARNESS_EXTERNAL_TRUST_UNAVAILABLE',
    'Execution is disabled: no authenticated orchestrator identity, independently approved Ed25519 trust anchor, and trusted nonce-delivery channel are configured',
  );
};

const parseAndVerifyExecutionManifest = (contents, publicKeyPem, trustedFingerprint) => {
  let manifest;
  try {
    manifest = JSON.parse(contents);
  } catch (error) {
    throw taggedError('HARNESS_MANIFEST_JSON', `Execution manifest is not valid JSON (${error.message})`);
  }
  return verifyInspectionSignature(manifest, publicKeyPem, trustedFingerprint);
};

const assertPostgresAddressMatches = (
  actual,
  expected,
  errorCode = 'HARNESS_IDENTITY_MISMATCH',
) => {
  const match = typeof actual === 'string'
    ? /^([^/]+)(?:\/([0-9]+))?$/.exec(actual)
    : null;
  const address = match?.[1];
  const prefix = match?.[2];
  if (!isIPv4(expected)
    || !address
    || !isIPv4(address)
    || (prefix !== undefined && prefix !== '32')
    || address !== expected) {
    throw taggedError(
      errorCode,
      `PostgreSQL container address: expected ${expected}, received ${actual}`,
    );
  }
};

const assertDatabaseIdentity = (
  manifest,
  actual,
  errorCode = 'HARNESS_IDENTITY_MISMATCH',
  expectedRole = 'postgres',
) => {
  const expected = manifest.expected.database;
  const actualIdentity = {
    database: actual.database_name,
    currentRole: actual.current_role,
    sessionRole: actual.session_role,
    serverAddress: actual.server_address,
    serverPort: actual.server_port,
  };
  const expectedIdentity = {
    database: expected.name,
    currentRole: expectedRole,
    sessionRole: expectedRole,
    serverAddress: expected.serverAddress,
    serverPort: expected.port,
  };
  for (const [field, wanted] of Object.entries(expectedIdentity)) {
    const received = actualIdentity[field];
    if (field === 'serverAddress') {
      assertPostgresAddressMatches(received, wanted, errorCode);
    } else if (received !== wanted) {
      throw taggedError(errorCode, `${field}: expected ${wanted}, received ${received}`);
    }
  }
};

const assertCleanupTargetIdentity = (manifest, actual) => {
  assertDatabaseIdentity(manifest, actual, 'HARNESS_CLEANUP_REFUSED');
};

const assertCleanupTarget = async (control, manifest) => {
  const { rows } = await control.query(
    `SELECT current_database() AS database_name,
            current_user AS current_role,
            session_user AS session_role,
            pg_catalog.inet_server_addr()::text AS server_address,
            pg_catalog.inet_server_port() AS server_port`,
  );
  if (rows.length !== 1) {
    throw taggedError('HARNESS_CLEANUP_REFUSED', 'Could not uniquely verify the cleanup target');
  }
  assertCleanupTargetIdentity(manifest, rows[0]);
};

const parseConnectionUri = (connectionString, expected) => {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw taggedError(
      'HARNESS_CONNECTION_REJECTED',
      'NEXA_R2_CONCURRENCY_TEST_DATABASE_URL is not a valid PostgreSQL URI',
    );
  }

  const schemeEnd = connectionString.indexOf('://');
  const authorityStart = schemeEnd + 3;
  const authorityEnd = connectionString.indexOf('/', authorityStart);
  const authority = authorityEnd < 0
    ? ''
    : connectionString.slice(authorityStart, authorityEnd);
  const atIndex = authority.lastIndexOf('@');
  const rawUserInfo = atIndex < 0 ? '' : authority.slice(0, atIndex);
  const hostAndPort = authority.slice(atIndex + 1);
  const rawEndpointMatch = /^([a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?):([0-9]+)$/.exec(hostAndPort);
  const rawHost = rawEndpointMatch?.[1];
  const rawPort = rawEndpointMatch?.[2];

  if (url.password !== '') {
    throw taggedError(
      'HARNESS_CONNECTION_REJECTED',
      'NEXA_R2_CONCURRENCY_TEST_DATABASE_URL must not contain a password; mount the isolated password file instead',
    );
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || connectionString.includes('?')
    || connectionString.includes('#')
    || url.search
    || url.hash
    || !rawHost
    || rawPort !== String(Number(rawPort))
    || rawUserInfo !== 'postgres'
    || rawHost !== expected.host
    || url.hostname !== expected.host
    || url.port !== String(expected.port)
    || url.username !== 'postgres'
    || url.password !== ''
    || url.pathname !== `/${expected.name}`) {
    throw taggedError(
      'HARNESS_CONNECTION_REJECTED',
      `Refusing connection URI that does not match the inspected manifest endpoint ${expected.host}:${expected.port}/${expected.name}`,
    );
  }

  if (rawPort !== String(expected.port)) {
    throw taggedError(
      'HARNESS_CONNECTION_REJECTED',
      `The URI must use the inspected database port ${expected.port}`,
    );
  }

  return {
    host: expected.host,
    port: expected.port,
    database: expected.name,
    user: 'postgres',
  };
};

const connectionConfigFromEnvironment = (manifest) => {
  const expected = manifest.expected.database;
  const connectionString = process.env.NEXA_R2_CONCURRENCY_TEST_DATABASE_URL;
  if (!connectionString) {
    throw taggedError(
      'HARNESS_CONNECTION_CONFIGURATION',
      'Set NEXA_R2_CONCURRENCY_TEST_DATABASE_URL to the database endpoint in the signed execution manifest',
    );
  }
  if (process.env.NEXA_R2_CONCURRENCY_TEST_CONFIRM_RUN_ID !== manifest.runId) {
    throw taggedError(
      'HARNESS_CONNECTION_CONFIGURATION',
      'Set NEXA_R2_CONCURRENCY_TEST_CONFIRM_RUN_ID to the runId in the signed manifest',
    );
  }

  const parsed = parseConnectionUri(connectionString, expected);
  const password = readVerifiedFileOnce(
    expected.passwordFile,
    'PostgreSQL password',
    MAX_PUBLIC_KEY_BYTES,
  ).replace(/[\r\n]+$/, '');
  if (!password) {
    throw taggedError('HARNESS_CONNECTION_CONFIGURATION', 'The isolated PostgreSQL password file is empty');
  }

  return {
    ...parsed,
    password,
    lockKeys: manifest.expected.lockKeys,
    manifest,
  };
};

const neutralizePostgresEnvironment = () => {
  for (const key of Object.keys(process.env)) {
    if (/^PG/i.test(key)) delete process.env[key];
  }
};

const makeClient = async (connectionConfig, applicationName) => {
  const {
    lockKeys,
    manifest,
    ...clientConfig
  } = connectionConfig;
  const client = new Client({
    ...clientConfig,
    application_name: applicationName,
    ssl: false,
    options: '-c search_path=public,extensions',
    connectionTimeoutMillis: 5000,
    query_timeout: 15000,
    statement_timeout: 12000,
    lock_timeout: 10000,
    idle_in_transaction_session_timeout: 30000,
    client_encoding: 'UTF8',
  });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT current_database() AS database_name,
              current_user AS current_role,
              session_user AS session_role,
              pg_catalog.inet_server_addr()::text AS server_address,
              pg_catalog.inet_server_port() AS server_port`,
    );
    if (rows.length !== 1) {
      throw taggedError('HARNESS_IDENTITY_MISMATCH', 'Could not uniquely verify a PostgreSQL session');
    }
    assertDatabaseIdentity(
      manifest,
      rows[0],
      'HARNESS_IDENTITY_MISMATCH',
      clientConfig.user,
    );
  } catch (error) {
    try {
      await client.end();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'PostgreSQL identity verification failed and the client connection could not be closed',
      );
    }
    throw error;
  }
  return client;
};

const executeFormattedSql = async (client, format, values) => {
  const { rows } = await client.query(
    'SELECT pg_catalog.format($1::text, VARIADIC $2::text[]) AS statement',
    [format, values],
  );
  await client.query(rows[0].statement);
};

const createAuthenticatedLogin = async (control, connectionConfig, runId) => {
  const roleName = `nexa_r2_login_${runId}`;
  const password = `${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}`;

  await executeFormattedSql(
    control,
    'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
    [roleName, password],
  );
  createdLoginRoles.push(roleName);

  await executeFormattedSql(
    control,
    'GRANT authenticated TO %I WITH INHERIT FALSE, SET TRUE',
    [roleName],
  );
  await executeFormattedSql(
    control,
    'GRANT CONNECT ON DATABASE %I TO %I',
    [connectionConfig.database, roleName],
  );

  return {
    roleName,
    client: await makeClient(
      { ...connectionConfig, user: roleName, password },
      `NexaR2_${runId.slice(0, 8)}_login`,
    ),
  };
};

const dropCreatedLoginRoles = async (control, databaseName) => {
  while (createdLoginRoles.length > 0) {
    const roleName = createdLoginRoles[0];
    await executeFormattedSql(
      control,
      'REVOKE authenticated FROM %I',
      [roleName],
    );
    await executeFormattedSql(
      control,
      'REVOKE CONNECT ON DATABASE %I FROM %I',
      [databaseName, roleName],
    );
    await executeFormattedSql(control, 'DROP ROLE %I', [roleName]);
    createdLoginRoles.shift();
  }
};

const rollbackAndClose = async (client) => {
  if (!client) return;
  try {
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
};

const closeAll = async (clients) => {
  const failures = [];
  for (const client of clients) {
    try {
      await rollbackAndClose(client);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'One or more PostgreSQL sessions failed to close cleanly');
  }
};

const beginAuthenticated = async (client, identity) => {
  await client.query('BEGIN');
  await client.query('SET LOCAL ROLE authenticated');
  await client.query(
    "SELECT pg_catalog.set_config('request.jwt.claims', $1, true)",
    [JSON.stringify({
      sub: identity.userId,
      email: identity.email,
      role: 'authenticated',
    })],
  );
};

const beginServiceRole = async (client) => {
  await client.query('BEGIN');
  await client.query('SET LOCAL ROLE service_role');
};

const requestDeletion = async (client, identity, publicUrl) => {
  await beginAuthenticated(client, identity);
  const { rows } = await client.query(
    'SELECT public.request_r2_image_deletion($1) AS response',
    [publicUrl],
  );
  const response = rows[0].response;
  const fixture = createdUrls.find((candidate) => candidate.publicUrl === publicUrl);
  if (fixture && response.request_id) fixture.requestIds.add(response.request_id);
  return response;
};

const claimDeletions = async (client, limit = 5) => {
  await beginServiceRole(client);
  const { rows } = await client.query(
    'SELECT * FROM public.claim_r2_image_deletion_requests($1)',
    [limit],
  );
  return rows;
};

const finishInTransaction = async (client, request, succeeded = true) => {
  const { rows } = await client.query(
    `SELECT public.finish_r2_image_deletion_request(
      $1::uuid, $2::uuid, $3::boolean, $4::text
    ) AS result`,
    [
      request.request_id,
      request.lease_token,
      succeeded,
      succeeded ? null : 'r2_delete_failed',
    ],
  );
  return rows[0].result;
};

const finishDeletion = async (client, request, succeeded = true) => {
  await beginServiceRole(client);
  return finishInTransaction(client, request, succeeded);
};

const seedLegacyRequest = async (client, publicUrl, identity, requestedAt = new Date()) => {
  const fixture = {
    publicUrl,
    requesterId: identity.userId,
    requestedAt,
  };

  await client.query('BEGIN');
  try {
    await client.query(
      'ALTER TABLE private.r2_image_deletions DISABLE TRIGGER capture_pending_r2_image_deletions',
    );
    await client.query(
      `INSERT INTO private.r2_image_deletions
         (public_url, status, requested_by, requested_at)
       VALUES ($1, 'pending', $2::uuid, $3::timestamptz)`,
      [publicUrl, identity.userId, requestedAt],
    );
    await client.query(
      'ALTER TABLE private.r2_image_deletions ENABLE TRIGGER capture_pending_r2_image_deletions',
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }

  createdLegacyRequests.push(fixture);
  return fixture;
};

const createIdentity = async (control, runId) => {
  let fixture;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const userId = randomUUID();
    const email = `r2-concurrency-${runId}-${attempt}@example.invalid`;
    const { rows } = await control.query(
      `SELECT
         EXISTS (SELECT 1 FROM auth.users WHERE id = $1::uuid OR email = $2) AS auth_collision,
         EXISTS (
           SELECT 1 FROM public.users
           WHERE auth_user_id = $1::uuid OR email = $2
         ) AS profile_collision`,
      [userId, email],
    );
    if (rows[0].auth_collision || rows[0].profile_collision) continue;
    fixture = { userId, email };
    break;
  }
  assert.ok(fixture, 'Could not reserve a collision-free test identity');

  const { rows: insertedUsers } = await control.query(
    `INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) VALUES (
      $1::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'authenticated', 'authenticated', $2, '',
      pg_catalog.now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{}'::jsonb, pg_catalog.now(), pg_catalog.now()
    )
    RETURNING id, email`,
    [fixture.userId, fixture.email],
  );
  assert.equal(insertedUsers.length, 1, 'Auth fixture insert must return exactly one created row');
  assert.equal(insertedUsers[0].id, fixture.userId);
  assert.equal(insertedUsers[0].email, fixture.email);
  createdUsers.push(fixture);

  const { rows } = await control.query(
    'SELECT id FROM public.users WHERE auth_user_id = $1::uuid AND email = $2',
    [fixture.userId, fixture.email],
  );
  assert.equal(rows.length, 1, 'Auth insert must provision exactly one linked profile');
  fixture.profileId = rows[0].id;
  return fixture;
};

const makeImageUrl = async (control, identity) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const publicUrl = `https://images.nexa-strike.com/clips/images/${identity.userId}/${randomUUID()}.png`;
    const { rows } = await control.query(
      `SELECT
         EXISTS (SELECT 1 FROM public.maps WHERE image_url = $1)
         OR EXISTS (SELECT 1 FROM public.utility_points WHERE image_url = $1)
         OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_in_image_url = $1)
         OR EXISTS (SELECT 1 FROM public.utility_points WHERE zoom_out_image_url = $1)
         OR EXISTS (SELECT 1 FROM public.clips WHERE file_path = $1)
         OR EXISTS (SELECT 1 FROM public.users WHERE profile_picture = $1)
         OR EXISTS (SELECT 1 FROM private.r2_image_deletion_requests WHERE public_url = $1)
         OR EXISTS (SELECT 1 FROM private.r2_image_deletions WHERE public_url = $1)
         OR EXISTS (
           SELECT 1
           FROM private.r2_image_deletion_legacy_transfers
           WHERE public_url = $1
         )
         AS url_collision`,
      [publicUrl],
    );
    if (rows[0].url_collision) continue;
    createdUrls.push({
      publicUrl,
      userId: identity.userId,
      profileId: identity.profileId,
      requestIds: new Set(),
      mapNames: [],
    });
    return publicUrl;
  }
  throw new Error('Could not generate an unused test image URL');
};

const insertMapReference = async (client, publicUrl, suffix) => {
  const fixture = createdUrls.find((candidate) => candidate.publicUrl === publicUrl);
  assert.ok(fixture, 'Map reference URL must belong to this harness run');
  const name = `R2 concurrency ${suffix}`;
  const { rows } = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM public.maps WHERE name = $1 OR image_url = $2
     ) AS collision`,
    [name, publicUrl],
  );
  assert.equal(rows[0].collision, false, 'Refusing to overwrite an existing map fixture');
  await client.query(
    'INSERT INTO public.maps (name, image_url) VALUES ($1, $2)',
    [name, publicUrl],
  );
  fixture.mapNames.push(name);
};

const postgresErrorWithContext = (label, originalError) => {
  const error = new Error(
    `${label}: PostgreSQL SQLSTATE ${originalError.code || 'unknown'}: ${originalError.message}`,
    { cause: originalError },
  );
  error.code = originalError.code;
  error.detail = originalError.detail;
  error.hint = originalError.hint;
  return error;
};

const observeLockWait = async (control, backendPid, label, operation, checkInterrupted) => {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  let latest;

  while (Date.now() < deadline) {
    checkInterrupted();
    if (operation.settled) {
      if (operation.outcome.error) {
        throw postgresErrorWithContext(label, operation.outcome.error);
      }
      throw new Error(`${label}: operation completed or failed before an observable lock wait`);
    }

    const { rows } = await control.query(
      `SELECT state, wait_event_type, wait_event,
              pg_catalog.pg_blocking_pids(pid) AS blocked_by,
              left(query, 180) AS query
       FROM pg_catalog.pg_stat_activity
       WHERE pid = $1`,
      [backendPid],
    );
    latest = rows[0];
    if (latest?.wait_event_type === 'Lock') return latest;
    await delay(LOCK_POLL_INTERVAL_MS);
  }

  const error = new Error(
    `${label}: timed out waiting for a PostgreSQL lock; last activity=${JSON.stringify(latest)}`,
  );
  error.code = 'HARNESS_LOCK_OBSERVATION_TIMEOUT';
  throw error;
};

const assertWaitingForRelationLock = async (control, backendPid, relationName, mode, label) => {
  const { rows } = await control.query(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_locks
       WHERE pid = $1
         AND locktype = 'relation'
         AND relation = pg_catalog.to_regclass($2)
         AND mode = $3
         AND NOT granted
     ) AS waiting`,
    [backendPid, relationName, mode],
  );
  assert.equal(
    rows[0].waiting,
    true,
    `${label}: backend must wait for ${mode} on ${relationName}, not an advisory lock`,
  );
};

const tracked = (promise) => {
  const state = { settled: false, outcome: undefined };
  state.promise = promise.then(
    (value) => {
      state.settled = true;
      state.outcome = { value };
      return state.outcome;
    },
    (error) => {
      state.settled = true;
      state.outcome = { error };
      return state.outcome;
    },
  );
  return state;
};

const outcomeValue = (outcome, label) => {
  if (outcome.error) {
    throw postgresErrorWithContext(label, outcome.error);
  }
  return outcome.value;
};

const assertRpcResult = (actual, expected, label) => {
  if (actual === 'lease_lost') {
    console.log(`RESULT ${label}: lease_lost`);
    if (expected !== 'lease_lost') {
      const error = new Error(`${label}: unexpected lease_lost; expected ${expected}`);
      error.code = 'HARNESS_LEASE_LOST';
      throw error;
    }
  }
  assert.equal(actual, expected, label);
};

const runCleanupTransaction = async (client, cleanup) => {
  await client.query('BEGIN');
  try {
    await cleanup();
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Fixture cleanup failed and rollback could not be confirmed',
      );
    }
    throw error;
  }
};

const cleanCreatedData = async (client) => {
  if (createdUrls.length === 0
    && createdUsers.length === 0
    && createdLegacyRequests.length === 0) return;

  await runCleanupTransaction(client, async () => {
    for (const fixture of createdUrls) {
      if (fixture.mapNames.length > 0) {
        await client.query(
          'DELETE FROM public.maps WHERE image_url = $1 AND name = ANY($2::text[])',
          [fixture.publicUrl, fixture.mapNames],
        );
      }
    }

    for (const fixture of createdLegacyRequests) {
      await client.query(
        `DELETE FROM private.r2_image_deletion_legacy_transfers
         WHERE public_url = $1
           AND legacy_requested_by = $2::uuid
           AND legacy_requested_at = $3::timestamptz`,
        [fixture.publicUrl, fixture.requesterId, fixture.requestedAt],
      );
      await client.query(
        `DELETE FROM private.r2_image_deletions
         WHERE public_url = $1
           AND requested_by = $2::uuid
           AND requested_at = $3::timestamptz
           AND status IN ('pending', 'completed')`,
        [fixture.publicUrl, fixture.requesterId, fixture.requestedAt],
      );
    }

    for (const fixture of createdUrls) {
      if (fixture.requestIds.size > 0) {
        await client.query(
          `DELETE FROM private.r2_image_deletion_requests
           WHERE public_url = $1
             AND requested_by_auth_user_id = $2::uuid
             AND requested_by_profile_id = $3
             AND request_id = ANY($4::uuid[])`,
          [
            fixture.publicUrl,
            fixture.userId,
            fixture.profileId,
            [...fixture.requestIds],
          ],
        );
      }
    }

    for (const fixture of createdUsers) {
      await client.query(
        'DELETE FROM public.users WHERE auth_user_id = $1::uuid AND email = $2',
        [fixture.userId, fixture.email],
      );
      await client.query(
        'DELETE FROM auth.users WHERE id = $1::uuid AND email = $2',
        [fixture.userId, fixture.email],
      );
    }
  });
  createdUrls.length = 0;
  createdUsers.length = 0;
  createdLegacyRequests.length = 0;
};

const assertNoPreviousRunFixtures = () => {
  if (createdUrls.length > 0
    || createdUsers.length > 0
    || createdLegacyRequests.length > 0
    || createdLoginRoles.length > 0) {
    throw taggedError(
      'HARNESS_PREVIOUS_RUN_STATE',
      'A prior run left tracked fixtures; refusing to reuse this process for another database',
    );
  }
};

const acquireHarnessLock = async (control, lockKeys) => {
  const { rows } = await control.query(
    'SELECT pg_catalog.pg_try_advisory_lock($1::integer, $2::integer) AS acquired',
    lockKeys,
  );
  if (!rows[0].acquired) {
    throw new Error('Another R2 concurrency harness holds the exclusive database session lock');
  }
};

const releaseHarnessLock = async (control, lockKeys) => {
  const { rows } = await control.query(
    'SELECT pg_catalog.pg_advisory_unlock($1::integer, $2::integer) AS released',
    lockKeys,
  );
  assert.equal(rows[0].released, true, 'Harness session lock was not held during cleanup');
};

const assertDedicatedTarget = async (control, manifest) => {
  const { rows } = await control.query(
    `WITH required_columns(schema_name, table_name, column_name) AS (
       VALUES
         ('auth', 'users', 'id'),
         ('auth', 'users', 'instance_id'),
         ('auth', 'users', 'aud'),
         ('auth', 'users', 'role'),
         ('auth', 'users', 'email'),
         ('auth', 'users', 'encrypted_password'),
         ('auth', 'users', 'email_confirmed_at'),
         ('auth', 'users', 'raw_app_meta_data'),
         ('auth', 'users', 'raw_user_meta_data'),
         ('auth', 'users', 'created_at'),
         ('auth', 'users', 'updated_at'),
         ('public', 'users', 'id'),
         ('public', 'users', 'auth_user_id'),
         ('public', 'users', 'email'),
         ('public', 'users', 'profile_picture'),
         ('public', 'users', 'role'),
         ('public', 'users', 'banned'),
         ('public', 'maps', 'name'),
         ('public', 'maps', 'image_url'),
         ('public', 'utility_points', 'image_url'),
         ('public', 'utility_points', 'zoom_in_image_url'),
         ('public', 'utility_points', 'zoom_out_image_url'),
         ('public', 'clips', 'file_path'),
         ('private', 'r2_image_deletion_requests', 'request_id'),
         ('private', 'r2_image_deletion_requests', 'public_url'),
         ('private', 'r2_image_deletion_requests', 'requested_by_auth_user_id'),
         ('private', 'r2_image_deletion_requests', 'requested_by_profile_id'),
         ('private', 'r2_image_deletion_requests', 'status'),
         ('private', 'r2_image_deletion_requests', 'attempts'),
         ('private', 'r2_image_deletion_requests', 'next_attempt_at'),
         ('private', 'r2_image_deletion_requests', 'lease_token'),
         ('private', 'r2_image_deletion_requests', 'lease_until'),
         ('private', 'r2_image_deletion_requests', 'completed_at'),
         ('private', 'r2_image_deletion_requests', 'last_error_code'),
         ('private', 'r2_image_deletion_legacy_transfers', 'public_url'),
         ('private', 'r2_image_deletion_legacy_transfers', 'legacy_requested_by'),
         ('private', 'r2_image_deletion_legacy_transfers', 'legacy_requested_at'),
         ('private', 'r2_image_deletion_legacy_transfers', 'request_id'),
         ('private', 'r2_image_deletion_legacy_transfers', 'outcome'),
         ('private', 'r2_image_deletion_legacy_transfers', 'previous_completed_at'),
         ('private', 'r2_image_deletion_legacy_transfers', 'legacy_completed_at'),
         ('private', 'r2_image_deletions', 'public_url'),
         ('private', 'r2_image_deletions', 'status'),
         ('private', 'r2_image_deletions', 'requested_by'),
         ('private', 'r2_image_deletions', 'requested_at'),
         ('private', 'r2_image_deletions', 'completed_at')
     )
     SELECT current_database() AS database_name,
            current_user AS current_role,
            session_user AS session_role,
            pg_catalog.inet_server_addr()::text AS server_address,
            pg_catalog.inet_server_port() AS server_port,
            pg_catalog.to_regclass('auth.users') IS NOT NULL AS has_auth_users,
            pg_catalog.to_regclass('public.users') IS NOT NULL AS has_users,
            pg_catalog.to_regclass('public.maps') IS NOT NULL AS has_maps,
            pg_catalog.to_regclass('public.utility_points') IS NOT NULL AS has_utility_points,
            pg_catalog.to_regclass('public.clips') IS NOT NULL AS has_clips,
            pg_catalog.to_regclass('private.r2_image_deletion_requests') IS NOT NULL AS has_queue,
            pg_catalog.to_regclass('private.r2_image_deletions') IS NOT NULL AS has_legacy_queue,
            pg_catalog.to_regprocedure('private.resolve_current_profile()') IS NOT NULL AS has_profile_resolver,
            pg_catalog.to_regprocedure('private.is_r2_image_referenced(text)') IS NOT NULL AS has_reference_checker,
            pg_catalog.to_regprocedure('private.handle_new_user()') IS NOT NULL AS has_auth_provisioner,
            pg_catalog.to_regprocedure(
              'private.transfer_legacy_r2_image_deletion(text,uuid,timestamptz,text,timestamptz)'
            ) IS NOT NULL AS has_legacy_transfer,
            pg_catalog.to_regprocedure(
              'private.import_legacy_r2_image_deletions()'
            ) IS NOT NULL AS has_legacy_import,
            pg_catalog.to_regprocedure('private.prevent_reference_to_deleting_r2_image()')
              IS NOT NULL AS has_reference_trigger_function,
            pg_catalog.to_regprocedure('public.request_r2_image_deletion(text)') IS NOT NULL AS has_request,
            pg_catalog.to_regprocedure('public.claim_r2_image_deletion_requests(integer)') IS NOT NULL AS has_claim,
            pg_catalog.to_regprocedure(
              'public.finish_r2_image_deletion_request(uuid,uuid,boolean,text)'
            ) IS NOT NULL AS has_finish,
            NOT EXISTS (
              SELECT 1
              FROM required_columns AS required
              WHERE NOT EXISTS (
                SELECT 1
                FROM information_schema.columns AS actual
                WHERE actual.table_schema = required.schema_name
                  AND actual.table_name = required.table_name
                  AND actual.column_name = required.column_name
              )
            ) AS has_required_columns,
            EXISTS (
              SELECT 1
              FROM pg_catalog.pg_trigger AS trigger_info
              WHERE trigger_info.tgrelid = pg_catalog.to_regclass('public.maps')
                AND trigger_info.tgname = 'guard_maps_r2_image_reference'
                AND trigger_info.tgfoid =
                  pg_catalog.to_regprocedure('private.prevent_reference_to_deleting_r2_image()')
                AND NOT trigger_info.tgisinternal
                AND trigger_info.tgenabled IN ('O', 'A')
                AND (trigger_info.tgtype & 4) <> 0
            ) AS has_reference_guard,
            EXISTS (
              SELECT 1
              FROM pg_catalog.pg_trigger AS trigger_info
              WHERE trigger_info.tgrelid = pg_catalog.to_regclass('auth.users')
                AND trigger_info.tgname = 'on_auth_user_created'
                AND trigger_info.tgfoid = pg_catalog.to_regprocedure('private.handle_new_user()')
                AND NOT trigger_info.tgisinternal
                AND trigger_info.tgenabled IN ('O', 'A')
                AND (trigger_info.tgtype & 4) <> 0
            ) AS has_auth_provisioning_trigger,
            EXISTS (
              SELECT 1
              FROM pg_catalog.pg_trigger AS trigger_info
              WHERE trigger_info.tgrelid = pg_catalog.to_regclass('private.r2_image_deletions')
                AND trigger_info.tgname = 'capture_pending_r2_image_deletions'
                AND trigger_info.tgfoid = pg_catalog.to_regprocedure(
                  'private.capture_legacy_r2_image_deletion()'
                )
                AND NOT trigger_info.tgisinternal
                AND trigger_info.tgenabled = 'O'
                AND trigger_info.tgtype = 21
            ) AS has_legacy_capture_trigger`,
  );
  const target = rows[0];
  assertDatabaseIdentity(manifest, target);

  for (const key of [
    'has_auth_users',
    'has_users',
    'has_maps',
    'has_utility_points',
    'has_clips',
    'has_queue',
    'has_legacy_queue',
    'has_profile_resolver',
    'has_reference_checker',
    'has_auth_provisioner',
    'has_legacy_transfer',
    'has_legacy_import',
    'has_reference_trigger_function',
    'has_request',
    'has_claim',
    'has_finish',
    'has_required_columns',
    'has_reference_guard',
    'has_auth_provisioning_trigger',
    'has_legacy_capture_trigger',
  ]) {
    assert.equal(target[key], true, `Required schema object or trigger is missing: ${key}`);
  }

  const { rows: queueRows } = await control.query(
    `SELECT
       (SELECT pg_catalog.count(*) FROM private.r2_image_deletion_requests) AS durable_count,
       (SELECT pg_catalog.count(*) FROM private.r2_image_deletions) AS legacy_count,
       (SELECT pg_catalog.count(*) FROM private.r2_image_deletion_legacy_transfers)
         AS transfer_count`,
  );
  assert.equal(
    Number(queueRows[0].durable_count)
      + Number(queueRows[0].legacy_count)
      + Number(queueRows[0].transfer_count),
    0,
    'Refusing to run while either deletion queue contains non-harness data',
  );
};

const failureCategory = (error) => {
  if (error.code === '40P01') return 'deadlock detected';
  if (error.code === '57014') return 'PostgreSQL statement timeout/cancel';
  if (error.code === '55P03') return 'PostgreSQL lock timeout';
  if (error.code === 'HARNESS_IDENTITY_MISMATCH') return 'database/container identity mismatch';
  if (error.code === 'HARNESS_IDENTITY_COLLISION') return 'execution resource ID collision';
  if (error.code === 'HARNESS_RUN_COLLISION') return 'concurrent in-process harness run refused';
  if (error.code === 'HARNESS_CLEANUP_REFUSED') return 'cleanup refused by target identity guard';
  if (error.code === 'HARNESS_PREVIOUS_RUN_STATE') return 'previous run cleanup state is unresolved';
  if (error.code?.startsWith('HARNESS_MANIFEST_')
    || error.code?.startsWith('HARNESS_INSPECTION_')
    || error.code?.startsWith('HARNESS_INSPECTOR_')) return 'execution attestation refusal';
  if (error.code === 'HARNESS_EXTERNAL_TRUST_UNAVAILABLE'
    || error.code?.startsWith('HARNESS_ATTESTATION_')) return 'execution trust registry refusal';
  if (error.code?.startsWith('HARNESS_INPUT_')) return 'execution input file refusal';
  if (error.code === 'HARNESS_CONNECTION_CONFIGURATION'
    || error.code === 'HARNESS_CONNECTION_REJECTED') return 'connection configuration refusal';
  if (['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ETIMEDOUT', 'ENOTFOUND'].includes(error.code)) {
    return 'connection failure';
  }
  if (error.code === '28P01' || error.code?.startsWith('08')) return 'connection/authentication failure';
  if (error.code === 'QUERY_TIMEOUT') return 'client query timeout';
  if (error.code === 'HARNESS_LOCK_OBSERVATION_TIMEOUT') return 'harness lock-observation timeout';
  if (error.code === 'HARNESS_LEASE_LOST') return 'unexpected lease_lost result';
  if (error.code === 'HARNESS_INTERRUPTED') return `interrupted by ${error.signal}`;
  if (error.code === 'ERR_ASSERTION') return 'functional assertion failure';
  if (error.code) return `PostgreSQL/client error ${error.code}`;
  return 'harness failure';
};

const runScenario = async (name, run, checkInterrupted) => {
  console.log(`RUN ${name}`);
  try {
    checkInterrupted();
    await run();
    checkInterrupted();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name} (${failureCategory(error)}): ${error.message}`);
    throw error;
  }
};

const createSingleRunGate = (operation) => {
  let running = false;
  return async (...args) => {
    if (running) {
      throw taggedError('HARNESS_RUN_COLLISION', 'Only one harness run may execute in this Node process');
    }
    running = true;
    try {
      return await operation(...args);
    } finally {
      running = false;
    }
  };
};

const runHarness = createSingleRunGate(async () => {
  assertNoPreviousRunFixtures();
  const interruption = { signal: null };
  const handleSignal = (signal) => {
    interruption.signal = interruption.signal || signal;
    process.exitCode = interruption.signal === 'SIGINT' ? 130 : 143;
  };
  const checkInterrupted = () => {
    if (!interruption.signal) return;
    const error = new Error(`Harness interrupted by ${interruption.signal}; unwinding for cleanup`);
    error.code = 'HARNESS_INTERRUPTED';
    error.signal = interruption.signal;
    throw error;
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  let manifest;
  let connectionConfig;
  let control;
  let lockAcquired = false;
  let runId;
  let identity;

  try {
    checkInterrupted();
    manifest = readExecutionManifest();
    connectionConfig = connectionConfigFromEnvironment(manifest);
    runId = manifest.runId;
    neutralizePostgresEnvironment();
    control = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_control`);
    checkInterrupted();
    await acquireHarnessLock(control, connectionConfig.lockKeys);
    lockAcquired = true;
    console.warn(
      'Harness advisory lock serializes harness instances only; stop external producers before an authorized run.',
    );
    await assertDedicatedTarget(control, manifest);
    checkInterrupted();
    identity = await createIdentity(control, runId);

    await runScenario('authenticated cannot SET ROLE to the isolated provisioner', async () => {
      let application;
      try {
        const login = await createAuthenticatedLogin(control, connectionConfig, runId);
        application = login.client;

        const { rows: loginRows } = await application.query(
          `SELECT session_user AS session_role,
                  current_user AS current_role,
                  role_info.rolcanlogin,
                  role_info.rolsuper,
                  role_info.rolcreatedb,
                  role_info.rolcreaterole,
                  role_info.rolreplication,
                  role_info.rolinherit,
                  role_info.rolbypassrls,
                  pg_catalog.pg_has_role(
                    session_user,
                    'nexa_strike_profile_provisioner',
                    'MEMBER'
                  ) AS login_has_provisioner_membership,
                  pg_catalog.has_function_privilege(
                    session_user,
                    'private.handle_new_user()',
                    'EXECUTE'
                  ) AS login_can_execute_auth_handler
           FROM pg_catalog.pg_roles AS role_info
           WHERE role_info.rolname = session_user`,
        );
        assert.equal(loginRows.length, 1, 'the test must connect as its temporary LOGIN role');
        assert.equal(loginRows[0].session_role, login.roleName);
        assert.equal(loginRows[0].current_role, login.roleName);
        assert.equal(loginRows[0].rolcanlogin, true);
        assert.equal(loginRows[0].rolsuper, false);
        assert.equal(loginRows[0].rolcreatedb, false);
        assert.equal(loginRows[0].rolcreaterole, false);
        assert.equal(loginRows[0].rolreplication, false);
        assert.equal(loginRows[0].rolinherit, false);
        assert.equal(loginRows[0].rolbypassrls, false);
        assert.equal(loginRows[0].login_has_provisioner_membership, false);
        assert.equal(loginRows[0].login_can_execute_auth_handler, false);

        await beginAuthenticated(application, identity);
        const { rows: appRoleRows } = await application.query(
          `SELECT current_user AS current_role,
                  pg_catalog.pg_has_role(
                    current_user,
                    'nexa_strike_profile_provisioner',
                    'MEMBER'
                  ) AS app_role_has_provisioner_membership,
                  pg_catalog.pg_has_role(
                    session_user,
                    'nexa_strike_profile_provisioner',
                    'MEMBER'
                  ) AS login_has_provisioner_membership,
                  pg_catalog.has_function_privilege(
                    current_user,
                    'private.handle_new_user()',
                    'EXECUTE'
                  ) AS app_role_can_execute_auth_handler,
                  NOT EXISTS (
                    SELECT 1
                    FROM pg_catalog.pg_proc AS function_info
                    JOIN pg_catalog.pg_roles AS provisioner
                      ON provisioner.oid = function_info.proowner
                    WHERE provisioner.rolname =
                      'nexa_strike_profile_provisioner'
                      AND function_info.prosecdef
                      AND (
                        pg_catalog.has_function_privilege(
                          session_user, function_info.oid, 'EXECUTE'
                        )
                        OR pg_catalog.has_function_privilege(
                          current_user, function_info.oid, 'EXECUTE'
                        )
                      )
                  ) AS no_callable_provisioner_definer`,
        );
        assert.equal(appRoleRows[0].current_role, 'authenticated');
        assert.equal(appRoleRows[0].app_role_has_provisioner_membership, false);
        assert.equal(appRoleRows[0].login_has_provisioner_membership, false);
        assert.equal(appRoleRows[0].app_role_can_execute_auth_handler, false);
        assert.equal(appRoleRows[0].no_callable_provisioner_definer, true);

        const url = await makeImageUrl(control, identity);
        const response = await requestDeletion(application, identity, url);
        assert.equal(response.status, 'pending');
        await application.query('COMMIT');

        await application.query('BEGIN');
        await application.query('SET LOCAL ROLE authenticated');
        await assert.rejects(
          application.query('SET ROLE nexa_strike_profile_provisioner'),
          (error) => error.code === '42501',
          'a real non-superuser login must not assume the provisioner role',
        );
        await application.query('ROLLBACK');
      } finally {
        await closeAll([application]);
      }
    }, checkInterrupted);

    await runScenario('request holds URL lock; concurrent claim skips then claims after commit', async () => {
      const url = await makeImageUrl(control, identity);
      let requester;
      let claimer;
      try {
        requester = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_reqclaim`);
        claimer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_claimreq`);
        const request = await requestDeletion(requester, identity, url);
        assert.equal(request.status, 'pending');

        const firstClaims = await claimDeletions(claimer);
        assert.equal(firstClaims.length, 0, 'claim must not take a URL locked by request');
        await claimer.query('COMMIT');
        await requester.query('COMMIT');

        const secondClaims = await claimDeletions(claimer);
        assert.equal(secondClaims.length, 1);
        assert.equal(secondClaims[0].public_url, url);
        assertRpcResult(
          await finishInTransaction(claimer, secondClaims[0]),
          'completed',
          'request then claim finalization',
        );
        await claimer.query('COMMIT');
      } finally {
        await closeAll([claimer, requester]);
      }
    }, checkInterrupted);

    await runScenario('claim holds URL lock; concurrent request observes processing', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      let claimer;
      let requester;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        claimer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_claim`);
        requester = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_request`);
        const request = await requestDeletion(setup, identity, url);
        assert.equal(request.status, 'pending');
        const fixture = createdUrls.find((candidate) => candidate.publicUrl === url);
        fixture.requestIds.add(request.request_id);
        await setup.query('COMMIT');

        const [claim] = await claimDeletions(claimer);
        assert.ok(claim);
        const { rows: pidRows } = await requester.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const pending = tracked(requestDeletion(requester, identity, url));
        await observeLockWait(control, pidRows[0].pid, 'claim versus request', pending, checkInterrupted);

        await claimer.query('COMMIT');
        const response = outcomeValue(await pending.promise, 'claim versus request');
        assert.equal(response.status, 'processing');
        assert.equal(response.request_id, claim.request_id);
        await requester.query('COMMIT');

        assertRpcResult(await finishDeletion(setup, claim), 'completed', 'claim then request finalization');
        await setup.query('COMMIT');
      } finally {
        await closeAll([claimer, requester, setup]);
      }
    }, checkInterrupted);

    await runScenario('finish holds URL lock; request waits and observes completed', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      let finisher;
      let requester;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        finisher = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_finish`);
        requester = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_request`);
        assert.equal((await requestDeletion(setup, identity, url)).status, 'pending');
        await setup.query('COMMIT');
        const [claim] = await claimDeletions(setup);
        assert.ok(claim);
        await setup.query('COMMIT');

        assertRpcResult(await finishDeletion(finisher, claim), 'completed', 'request versus finish');
        const { rows: pidRows } = await requester.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const pending = tracked(requestDeletion(requester, identity, url));
        await observeLockWait(control, pidRows[0].pid, 'finish versus request', pending, checkInterrupted);

        await finisher.query('COMMIT');
        const response = outcomeValue(await pending.promise, 'finish versus request');
        assert.equal(response.status, 'completed');
        assert.equal(response.request_id, claim.request_id);
        await requester.query('COMMIT');
      } finally {
        await closeAll([finisher, requester, setup]);
      }
    }, checkInterrupted);

    await runScenario('two concurrent claims cannot receive the same request', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      let firstClaimer;
      let secondClaimer;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        firstClaimer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_claim1`);
        secondClaimer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_claim2`);
        assert.equal((await requestDeletion(setup, identity, url)).status, 'pending');
        await setup.query('COMMIT');

        const firstClaims = await claimDeletions(firstClaimer);
        assert.equal(firstClaims.length, 1);
        const secondClaims = await claimDeletions(secondClaimer);
        assert.equal(secondClaims.length, 0);
        await secondClaimer.query('COMMIT');
        await firstClaimer.query('COMMIT');

        assertRpcResult(await finishDeletion(setup, firstClaims[0]), 'completed', 'concurrent claims');
        await setup.query('COMMIT');
      } finally {
        await closeAll([secondClaimer, firstClaimer, setup]);
      }
    }, checkInterrupted);

    await runScenario('legacy producer blocked by transfer is captured exactly once', async () => {
      const preexistingUrl = await makeImageUrl(control, identity);
      const concurrentProducerUrl = await makeImageUrl(control, identity);
      const preexistingRequestedAt = new Date();
      const concurrentRequestedAt = new Date();
      await seedLegacyRequest(control, preexistingUrl, identity, preexistingRequestedAt);

      let transfer;
      let producer;
      let legacyWorker;
      let legacyProducer;
      try {
        transfer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_transfer`);
        producer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_legacy`);
        legacyWorker = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_oldworker`);
        legacyProducer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_oldproducer`);
        await transfer.query('BEGIN');
        await transfer.query('SELECT private.import_legacy_r2_image_deletions()');

        await beginServiceRole(legacyWorker);
        await assert.rejects(
          legacyWorker.query(
            'SELECT public.complete_r2_image_deletion($1::text)',
            [preexistingUrl],
          ),
          (error) => error.code === '42501',
          'the retired legacy worker RPC must reject service_role during import',
        );
        await legacyWorker.query('ROLLBACK');

        await beginServiceRole(legacyProducer);
        await assert.rejects(
          legacyProducer.query(
            'SELECT public.begin_r2_image_deletion($1::text)',
            [concurrentProducerUrl],
          ),
          (error) => error.code === '42501',
          'the retired legacy producer RPC must reject service_role during import',
        );
        await legacyProducer.query('ROLLBACK');

        const { rows: pidRows } = await producer.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const pending = tracked(
          producer.query(
            `INSERT INTO private.r2_image_deletions
               (public_url, status, requested_by, requested_at)
             VALUES ($1, 'pending', $2::uuid, $3::timestamptz)
             RETURNING public_url`,
            [concurrentProducerUrl, identity.userId, concurrentRequestedAt],
          ),
        );
        await observeLockWait(
          control,
          pidRows[0].pid,
          'legacy producer versus queue transfer',
          pending,
          checkInterrupted,
        );
        await assertWaitingForRelationLock(
          control,
          pidRows[0].pid,
          'private.r2_image_deletions',
          'RowExclusiveLock',
          'legacy producer versus queue transfer',
        );

        await transfer.query('COMMIT');
        const producerResult = outcomeValue(
          await pending.promise,
          'legacy producer versus queue transfer',
        );
        assert.equal(producerResult.rows.length, 1);
        assert.equal(producerResult.rows[0].public_url, concurrentProducerUrl);

        const { rows } = await control.query(
          `SELECT
             queue.public_url,
             queue.request_id,
             queue.status,
             pg_catalog.count(transfer.public_url)::integer AS transfer_count
           FROM private.r2_image_deletion_requests AS queue
           JOIN private.r2_image_deletion_legacy_transfers AS transfer
             ON transfer.request_id = queue.request_id
           WHERE queue.public_url = ANY($1::text[])
           GROUP BY queue.public_url, queue.request_id, queue.status
           ORDER BY queue.public_url`,
          [[preexistingUrl, concurrentProducerUrl]],
        );
        assert.equal(rows.length, 2, 'both legacy requests must have durable queue rows');
        for (const row of rows) {
          assert.equal(row.status, 'pending');
          assert.equal(row.transfer_count, 1, 'a legacy URL must be transferred once');
          const fixture = createdUrls.find((candidate) => candidate.publicUrl === row.public_url);
          assert.ok(fixture, 'transferred URL must be registered for scoped cleanup');
          fixture.requestIds.add(row.request_id);
        }
      } finally {
        await closeAll([legacyProducer, legacyWorker, producer, transfer]);
      }
    }, checkInterrupted);

    await runScenario('new finish waits for import before URL lock and recovers an expired lease', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      let transfer;
      let finisher;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        transfer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_transfer`);
        finisher = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_finish`);

        const request = await requestDeletion(setup, identity, url);
        assert.equal(request.status, 'pending');
        const fixture = createdUrls.find((candidate) => candidate.publicUrl === url);
        fixture.requestIds.add(request.request_id);
        await setup.query('COMMIT');
        const [oldLease] = await claimDeletions(setup);
        assert.ok(oldLease);
        await setup.query('COMMIT');

        await control.query(
          `UPDATE private.r2_image_deletion_requests
           SET lease_until = pg_catalog.clock_timestamp() + INTERVAL '2 seconds'
           WHERE request_id = $1::uuid`,
          [oldLease.request_id],
        );
        await seedLegacyRequest(control, url, identity, new Date());

        await transfer.query('BEGIN');
        await transfer.query('SELECT private.import_legacy_r2_image_deletions()');

        const { rows: pidRows } = await finisher.query(
          'SELECT pg_catalog.pg_backend_pid() AS pid',
        );
        const pendingFinish = tracked(finishDeletion(finisher, oldLease));
        await observeLockWait(
          control,
          pidRows[0].pid,
          'new finish versus legacy import',
          pendingFinish,
          checkInterrupted,
        );
        await assertWaitingForRelationLock(
          control,
          pidRows[0].pid,
          'private.r2_image_deletions',
          'RowExclusiveLock',
          'new finish versus legacy import',
        );

        const { rows: timingRows } = await control.query(
          `SELECT lease_until > pg_catalog.clock_timestamp() AS still_valid,
                  GREATEST(
                    0,
                    CEIL(EXTRACT(EPOCH FROM (
                      lease_until - pg_catalog.clock_timestamp()
                    )) * 1000)
                  )::integer AS remaining_ms
           FROM private.r2_image_deletion_requests
           WHERE request_id = $1::uuid`,
          [oldLease.request_id],
        );
        assert.equal(timingRows.length, 1, 'the claimed request must retain its lease row');
        assert.equal(
          timingRows[0].still_valid,
          true,
          'finish must start waiting before the lease expires',
        );
        await delay(timingRows[0].remaining_ms + 100);
        checkInterrupted();
        const { rows: expiredRows } = await control.query(
          `SELECT lease_until <= pg_catalog.clock_timestamp() AS expired
           FROM private.r2_image_deletion_requests
           WHERE request_id = $1::uuid`,
          [oldLease.request_id],
        );
        assert.equal(expiredRows[0].expired, true, 'lease must expire while finish remains blocked');

        await transfer.query('COMMIT');
        assertRpcResult(
          outcomeValue(await pendingFinish.promise, 'new finish versus legacy import'),
          'lease_lost',
          'expired lease after import lock wait',
        );
        await finisher.query('COMMIT');

        const [newLease] = await claimDeletions(setup);
        assert.ok(newLease, 'the expired processing request must be reclaimable');
        assert.notEqual(newLease.lease_token, oldLease.lease_token);
        await setup.query('COMMIT');
        assertRpcResult(
          await finishDeletion(setup, newLease),
          'completed',
          'reclaimed request after import',
        );
        await setup.query('COMMIT');

        const { rows } = await control.query(
          `SELECT
             queue.status,
             legacy.status AS legacy_status,
             transfer.outcome,
             pg_catalog.count(*) OVER () AS match_count
           FROM private.r2_image_deletion_requests AS queue
           JOIN private.r2_image_deletions AS legacy
             ON legacy.public_url = queue.public_url
           JOIN private.r2_image_deletion_legacy_transfers AS transfer
             ON transfer.public_url = queue.public_url
           WHERE queue.public_url = $1`,
          [url],
        );
        assert.equal(rows.length, 1);
        assert.equal(rows[0].match_count, '1');
        assert.equal(rows[0].status, 'completed');
        assert.equal(rows[0].legacy_status, 'completed');
        assert.equal(rows[0].outcome, 'legacy_completed');
      } finally {
        await closeAll([finisher, transfer, setup]);
      }
    }, checkInterrupted);

    await runScenario('failed import transaction leaves source intact and can be retried', async () => {
      const firstUrl = await makeImageUrl(control, identity);
      const failureUrl = await makeImageUrl(control, identity);
      await seedLegacyRequest(
        control,
        firstUrl,
        identity,
        new Date(Date.now() - 2000),
      );
      await seedLegacyRequest(
        control,
        failureUrl,
        identity,
        new Date(Date.now() - 1000),
      );
      const targetUrls = [firstUrl, failureUrl];

      let transfer;
      try {
        await control.query(`
          CREATE FUNCTION private.fail_r2_legacy_import_test()
          RETURNS trigger
          LANGUAGE plpgsql
          SET search_path = ''
          AS $function$
          BEGIN
            IF pg_catalog.current_setting(
                 'nexa.test_r2_import_failure_url',
                 true
               ) = NEW.public_url
            THEN
              RAISE EXCEPTION 'forced legacy import failure'
                USING ERRCODE = 'P0001';
            END IF;
            RETURN NEW;
          END;
          $function$;
        `);
        await control.query(
          'REVOKE ALL ON FUNCTION private.fail_r2_legacy_import_test() FROM PUBLIC, anon, authenticated, service_role',
        );
        await control.query(`
          CREATE TRIGGER fail_r2_legacy_import_test
          BEFORE INSERT ON private.r2_image_deletion_legacy_transfers
          FOR EACH ROW
          EXECUTE FUNCTION private.fail_r2_legacy_import_test()
        `);

        transfer = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_failure`);
        await transfer.query('BEGIN');
        await transfer.query(
          `SELECT pg_catalog.set_config(
             'nexa.test_r2_import_failure_url',
             $1,
             true
           )`,
          [failureUrl],
        );
        await assert.rejects(
          transfer.query('SELECT private.import_legacy_r2_image_deletions()'),
          (error) => error.code === 'P0001',
          'a later ledger failure must roll back earlier rows in the same import',
        );
        await transfer.query('ROLLBACK');

        const { rows: unchangedRows } = await control.query(
          `SELECT
             (SELECT count(*) FROM private.r2_image_deletions
              WHERE public_url = ANY($1::text[]) AND status = 'pending') AS source_count,
             (SELECT count(*) FROM private.r2_image_deletion_requests
              WHERE public_url = ANY($1::text[])) AS durable_count,
             (SELECT count(*) FROM private.r2_image_deletion_legacy_transfers
              WHERE public_url = ANY($1::text[])) AS ledger_count`,
          [targetUrls],
        );
        assert.equal(unchangedRows[0].source_count, '2');
        assert.equal(unchangedRows[0].durable_count, '0');
        assert.equal(unchangedRows[0].ledger_count, '0');
      } finally {
        if (transfer) await closeAll([transfer]);
        await control.query(
          'DROP TRIGGER IF EXISTS fail_r2_legacy_import_test ON private.r2_image_deletion_legacy_transfers',
        );
        await control.query(
          'DROP FUNCTION IF EXISTS private.fail_r2_legacy_import_test()',
        );
      }

      await control.query('SELECT private.import_legacy_r2_image_deletions()');
      const { rows: retriedRows } = await control.query(
        `SELECT queue.public_url, queue.request_id, queue.status, transfer.outcome
         FROM private.r2_image_deletion_requests AS queue
         JOIN private.r2_image_deletion_legacy_transfers AS transfer
           ON transfer.request_id = queue.request_id
         WHERE queue.public_url = ANY($1::text[])
         ORDER BY queue.public_url`,
        [targetUrls],
      );
      assert.equal(retriedRows.length, 2);
      for (const row of retriedRows) {
        const fixture = createdUrls.find((candidate) => candidate.publicUrl === row.public_url);
        fixture.requestIds.add(row.request_id);
        assert.equal(row.status, 'pending');
        assert.equal(row.outcome, 'inserted');
      }
    }, checkInterrupted);

    await runScenario('lease expires while finish waits for the URL advisory lock', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      let blocker;
      let finisher;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        blocker = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_blocker`);
        finisher = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_finish`);
        assert.equal((await requestDeletion(setup, identity, url)).status, 'pending');
        await setup.query('COMMIT');
        const [claim] = await claimDeletions(setup);
        assert.ok(claim);
        await setup.query('COMMIT');

        const { rows } = await setup.query(
          `UPDATE private.r2_image_deletion_requests
           SET lease_until = pg_catalog.clock_timestamp() + INTERVAL '3 seconds'
           WHERE request_id = $1::uuid
           RETURNING lease_until`,
          [claim.request_id],
        );
        assert.equal(rows.length, 1);

        await blocker.query('BEGIN');
        await blocker.query(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [url],
        );
        const { rows: pidRows } = await finisher.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const pending = tracked(finishDeletion(finisher, claim));
        await observeLockWait(control, pidRows[0].pid, 'expired lease while finish waits', pending, checkInterrupted);

        const { rows: timingRows } = await control.query(
          `SELECT lease_until > pg_catalog.clock_timestamp() AS still_valid,
                  GREATEST(
                    0,
                    CEIL(EXTRACT(EPOCH FROM (lease_until - pg_catalog.clock_timestamp())) * 1000)
                  )::integer AS remaining_ms
           FROM private.r2_image_deletion_requests
           WHERE request_id = $1::uuid`,
          [claim.request_id],
        );
        assert.equal(timingRows[0].still_valid, true, 'finish must be waiting before lease expiry');
        await delay(timingRows[0].remaining_ms + 100);
        checkInterrupted();
        const { rows: expiredRows } = await control.query(
          `SELECT lease_until <= pg_catalog.clock_timestamp() AS expired
           FROM private.r2_image_deletion_requests
           WHERE request_id = $1::uuid`,
          [claim.request_id],
        );
        assert.equal(expiredRows[0].expired, true, 'lease must expire while finish remains blocked');
        await blocker.query('COMMIT');
        assertRpcResult(
          outcomeValue(await pending.promise, 'expired lease while finish waits'),
          'lease_lost',
          'lease expiry during finish wait',
        );
        await finisher.query('COMMIT');
      } finally {
        await closeAll([blocker, finisher, setup]);
      }
    }, checkInterrupted);

    await runScenario('reclaimed lease rejects the previous worker token', async () => {
      const url = await makeImageUrl(control, identity);
      let setup;
      try {
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        assert.equal((await requestDeletion(setup, identity, url)).status, 'pending');
        await setup.query('COMMIT');
        const [oldLease] = await claimDeletions(setup);
        assert.ok(oldLease);
        await setup.query('COMMIT');

        await setup.query(
          `UPDATE private.r2_image_deletion_requests
           SET lease_until = pg_catalog.clock_timestamp() - INTERVAL '1 second'
           WHERE request_id = $1::uuid`,
          [oldLease.request_id],
        );
        const [newLease] = await claimDeletions(setup);
        assert.ok(newLease);
        assert.notEqual(newLease.lease_token, oldLease.lease_token);
        await setup.query('COMMIT');

        assertRpcResult(await finishDeletion(setup, oldLease), 'lease_lost', 'stale lease token');
        await setup.query('COMMIT');
        assertRpcResult(await finishDeletion(setup, newLease), 'completed', 'reclaimed lease token');
        await setup.query('COMMIT');
      } finally {
        await closeAll([setup]);
      }
    }, checkInterrupted);

    await runScenario('reference insertion racing request is serialized in both orders', async () => {
      const referenceWinsUrl = await makeImageUrl(control, identity);
      const requestWinsUrl = await makeImageUrl(control, identity);
      let inserter;
      let requester;
      let setup;
      try {
        inserter = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_insert`);
        requester = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_request`);
        setup = await makeClient(connectionConfig, `NexaR2_${runId.slice(0, 8)}_setup`);
        await inserter.query('BEGIN');
        await insertMapReference(inserter, referenceWinsUrl, `${runId}_reference_first`);
        const { rows: firstPidRows } = await requester.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const firstRequest = tracked(requestDeletion(requester, identity, referenceWinsUrl));
        await observeLockWait(
          control,
          firstPidRows[0].pid,
          'reference insert versus request',
          firstRequest,
          checkInterrupted,
        );
        await inserter.query('COMMIT');
        const referenced = outcomeValue(await firstRequest.promise, 'reference insert versus request');
        assert.equal(referenced.status, 'referenced');
        await requester.query('COMMIT');

        const request = await requestDeletion(setup, identity, requestWinsUrl);
        assert.equal(request.status, 'pending');

        await inserter.query('BEGIN');
        const { rows: secondPidRows } = await inserter.query('SELECT pg_catalog.pg_backend_pid() AS pid');
        const concurrentInsert = tracked(
          insertMapReference(inserter, requestWinsUrl, `${runId}_request_first`),
        );
        await observeLockWait(
          control,
          secondPidRows[0].pid,
          'request versus reference insert',
          concurrentInsert,
          checkInterrupted,
        );
        await setup.query('COMMIT');
        const insertOutcome = await concurrentInsert.promise;
        assert.equal(insertOutcome.error?.code, '55000');
        await inserter.query('ROLLBACK');
      } finally {
        await closeAll([setup, inserter, requester]);
      }
    }, checkInterrupted);
  } finally {
    try {
      if (control && lockAcquired) {
        await assertCleanupTarget(control, manifest);
        try {
          await cleanCreatedData(control);
        } finally {
          try {
            await dropCreatedLoginRoles(control, connectionConfig.database);
          } finally {
            await releaseHarnessLock(control, connectionConfig.lockKeys);
          }
        }
      }
    } finally {
      try {
        if (control) await control.end();
      } finally {
        process.removeListener('SIGINT', handleSignal);
        process.removeListener('SIGTERM', handleSignal);
      }
    }
  }
});

if (require.main === module) {
  runHarness().catch((error) => {
    console.error(`${failureCategory(error)}: ${error.stack || error.message}`);
    if (error.code === 'HARNESS_INTERRUPTED') {
      process.exitCode = error.signal === 'SIGINT' ? 130 : 143;
    } else if (process.exitCode === undefined || process.exitCode === 0) {
      process.exitCode = 1;
    }
  });
}

module.exports = {
  runHarness,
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
};
