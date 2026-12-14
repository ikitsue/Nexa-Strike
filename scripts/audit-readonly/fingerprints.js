'use strict';

const crypto = require('node:crypto');
const { types } = require('node:util');

const FINGERPRINT_FORMAT_VERSION = 2;
const SLICE_IDENTITY_VERSION = 1;
const MANIFEST_DIGEST_FORMAT_VERSION = 1;
const QUERY_FINGERPRINT_PREFIX = `nexa-query-fingerprint:v${FINGERPRINT_FORMAT_VERSION}:sha256:`;
const SLICE_ID_PREFIX = `slice:v${SLICE_IDENTITY_VERSION}:`;
const HASH_DOMAIN = Buffer.from('NexaStrike/audit-query-fingerprint\0', 'utf8');
const MANIFEST_DIGEST_PREFIX = `nexa-manifest-digest:v${MANIFEST_DIGEST_FORMAT_VERSION}:sha256:`;
const MANIFEST_HASH_DOMAIN = Buffer.from('NexaStrike/audit-manifest\0', 'utf8');
const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// Canonical JSON v1 sorts keys by UTF-16 code units, preserves array order and Unicode
// without normalization, encodes finite numbers with JSON.stringify (-0 becomes 0),
// and hashes the resulting UTF-8 bytes; null is "null". Accessors, proxies and dangerous
// keys are rejected rather than evaluated or normalized.
function assertWellFormedUnicode(value, fieldName) {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) {
        throw new TypeError(`${fieldName} must contain well-formed Unicode`);
      }
      index += 1;
    } else if (codeUnit >= 0xDC00 && codeUnit <= 0xDFFF) {
      throw new TypeError(`${fieldName} must contain well-formed Unicode`);
    }
  }
}

function canonicalJson(value, ancestors = new Set()) {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'string') {
    assertWellFormedUnicode(value, 'JSON string');
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('JSON numbers must be finite');
    }
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') {
    throw new TypeError('Fingerprint metadata must contain only JSON values');
  }
  if (types.isProxy(value)) {
    throw new TypeError('Fingerprint metadata must not contain proxies');
  }
  if (ancestors.has(value)) {
    throw new TypeError('Fingerprint metadata must not contain cycles');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError('Fingerprint arrays must be plain arrays');
      }
      const ownKeys = Reflect.ownKeys(value);
      if (ownKeys.some((key) => typeof key !== 'string'
        || (key !== 'length' && !/^(0|[1-9]\d*)$/.test(key)))) {
        throw new TypeError('Fingerprint arrays must not have extra properties');
      }

      const items = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          throw new TypeError('Fingerprint arrays must not contain holes or accessors');
        }
        items.push(canonicalJson(descriptor.value, ancestors));
      }
      if (ownKeys.length !== value.length + 1) {
        throw new TypeError('Fingerprint arrays must not contain holes or extra properties');
      }
      return `[${items.join(',')}]`;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Fingerprint objects must be plain objects');
    }

    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== 'string')) {
      throw new TypeError('Fingerprint objects must not contain symbol keys');
    }
    const keys = ownKeys.sort();
    const properties = [];
    for (const key of keys) {
      if (DANGEROUS_JSON_KEYS.has(key)) {
        throw new TypeError('Fingerprint objects must not contain dangerous keys');
      }
      assertWellFormedUnicode(key, 'JSON object key');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
        throw new TypeError('Fingerprint objects must contain enumerable data properties only');
      }
      properties.push(`${JSON.stringify(key)}:${canonicalJson(descriptor.value, ancestors)}`);
    }
    return `{${properties.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

function canonicalJsonCopy(value, fieldName) {
  const serialized = canonicalJson(value);
  const copy = JSON.parse(serialized);
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) {
    throw new TypeError(`${fieldName} must be a plain object`);
  }
  return copy;
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${fieldName} must be a non-empty string`);
  }
  assertWellFormedUnicode(value, fieldName);
}

function assertBlockId(blockId) {
  assertNonEmptyString(blockId, 'blockId');
  if (!/^[A-Z][A-Z0-9]{0,15}$/.test(blockId)) {
    throw new TypeError('blockId must use the stable uppercase identifier format');
  }
}

function createStableSliceId(input) {
  input = canonicalJsonCopy(input, 'Slice identity input');
  const keys = Object.keys(input).sort();
  if (keys.length !== 2 || keys[0] !== 'blockId' || keys[1] !== 'scopeKey') {
    throw new TypeError('Slice identity input must contain only blockId and scopeKey');
  }

  const { blockId, scopeKey } = input;
  assertBlockId(blockId);
  assertNonEmptyString(scopeKey, 'scopeKey');

  const identity = canonicalJson({
    identityVersion: SLICE_IDENTITY_VERSION,
    blockId,
    scopeKey,
  });
  const digest = crypto.createHash('sha256').update(identity, 'utf8').digest('hex');
  return `${SLICE_ID_PREFIX}${blockId}:${digest}`;
}

function frame(hash, bytes) {
  if (bytes.length > 0xFFFFFFFF) {
    throw new RangeError('Fingerprint component exceeds the supported size');
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  hash.update(length);
  hash.update(bytes);
}

function createQueryFingerprint(input) {
  input = canonicalJsonCopy(input, 'Fingerprint input');
  const expectedKeys = [
    'allowedParameterNames',
    'blockDefinition',
    'manifestVersion',
    'outputContract',
    'parameters',
    'scopeKey',
    'scope',
    'sliceId',
    'sql',
  ].sort();
  const keys = Object.keys(input).sort();
  if (keys.length !== expectedKeys.length
    || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new TypeError('Fingerprint input has missing or unsupported fields');
  }

  const {
    allowedParameterNames,
    blockDefinition,
    manifestVersion,
    outputContract,
    parameters,
    scopeKey,
    scope,
    sliceId,
    sql,
  } = input;

  assertNonEmptyString(manifestVersion, 'manifestVersion');
  if (typeof sql !== 'string') {
    throw new TypeError('sql must be a string');
  }
  assertWellFormedUnicode(sql, 'sql');
  if (!blockDefinition || typeof blockDefinition !== 'object' || Array.isArray(blockDefinition)) {
    throw new TypeError('blockDefinition must be an object');
  }
  assertBlockId(blockDefinition.id);
  assertNonEmptyString(scopeKey, 'scopeKey');
  if (sliceId !== createStableSliceId({ blockId: blockDefinition.id, scopeKey })) {
    throw new TypeError('sliceId does not match the block and scope key');
  }
  assertNonEmptyString(blockDefinition.blockVersion, 'blockVersion');
  if (!Number.isInteger(blockDefinition.definitionRevision)
    || blockDefinition.definitionRevision < 1) {
    throw new TypeError('definitionRevision must be a positive integer');
  }
  if (!Array.isArray(blockDefinition.dependencies)
    || blockDefinition.dependencies.some((dependency) => typeof dependency !== 'string')) {
    throw new TypeError('blockDefinition.dependencies must be an array of strings');
  }
  if (!Array.isArray(allowedParameterNames)
    || allowedParameterNames.some((name) => typeof name !== 'string' || name.length === 0)) {
    throw new TypeError('allowedParameterNames must be an array of non-empty strings');
  }
  const allowedNames = [...allowedParameterNames].sort();
  if (new Set(allowedNames).size !== allowedNames.length) {
    throw new TypeError('allowedParameterNames must not contain duplicates');
  }
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)
    || (Object.getPrototypeOf(parameters) !== Object.prototype
      && Object.getPrototypeOf(parameters) !== null)) {
    throw new TypeError('parameters must be a plain object');
  }
  for (const name of Object.keys(parameters)) {
    if (!allowedNames.includes(name)) {
      throw new TypeError(`Unauthorized parameter: ${name}`);
    }
  }

  const metadata = {
    fingerprintFormatVersion: FINGERPRINT_FORMAT_VERSION,
    manifestVersion,
    block: {
      id: blockDefinition.id,
      blockVersion: blockDefinition.blockVersion,
      definitionRevision: blockDefinition.definitionRevision,
      dependencies: blockDefinition.dependencies,
      functionalScope: blockDefinition.functionalScope,
      expectedOutput: blockDefinition.expectedOutput,
      businessResultKind: blockDefinition.businessResultKind,
    },
    allowedParameterNames: allowedNames,
    parameters,
    slice: {
      id: sliceId,
      scopeKey,
    },
    scope,
    outputContract,
  };
  const metadataBytes = Buffer.from(canonicalJson(metadata), 'utf8');
  const sqlBytes = Buffer.from(sql, 'utf8');
  const hash = crypto.createHash('sha256');
  hash.update(HASH_DOMAIN);
  frame(hash, metadataBytes);
  frame(hash, sqlBytes);
  return `${QUERY_FINGERPRINT_PREFIX}${hash.digest('hex')}`;
}

function createManifestDigest(manifest) {
  const canonical = canonicalJsonCopy(manifest, 'Manifest digest input');
  const bytes = Buffer.from(canonicalJson(canonical), 'utf8');
  const hash = crypto.createHash('sha256');
  hash.update(MANIFEST_HASH_DOMAIN);
  frame(hash, bytes);
  return `${MANIFEST_DIGEST_PREFIX}${hash.digest('hex')}`;
}

module.exports = Object.freeze({
  FINGERPRINT_FORMAT_VERSION,
  SLICE_IDENTITY_VERSION,
  MANIFEST_DIGEST_FORMAT_VERSION,
  createStableSliceId,
  createQueryFingerprint,
  createManifestDigest,
});
