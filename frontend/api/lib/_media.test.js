const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const zlib = require('node:zlib');
const sharp = require('sharp');
const { createMediaHandler } = require('../../server/media/_media');
const {
  IMAGE_SANITIZER_VERSION,
  MAX_IMAGE_SIZE,
  UPLOAD_URL_TTL_SECONDS,
} = require('../../server/media/_r2');
const {
  ImageSanitizationError,
  MAX_IMAGE_PIXELS,
  isValidImage,
  sanitizeImage,
} = require('../../server/media/_image');

const ENV = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'test-publishable-key',
  CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_BUCKET_NAME: 'nexa-images',
  R2_STAGING_ACCESS_KEY_ID: 'test-staging-access-key',
  R2_STAGING_SECRET_ACCESS_KEY: 'test-staging-secret-key',
  R2_STAGING_BUCKET_NAME: 'nexa-images-staging',
  R2_PUBLIC_KEY_SECRET: 'test-public-key-secret-that-is-long-enough',
  R2_ENDPOINT: 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',
  R2_PUBLIC_URL: 'https://images.nexa-strike.com',
};
const USER_ID = '123e4567-e89b-42d3-a456-426614174000';
const PUBLIC_IMAGE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let VALID_IMAGE;

const createStaticImage = async (format) => {
  const raw = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
    255, 0, 255, 255, 0, 255, 255, 255,
  ]);
  const pipeline = sharp(raw, { raw: { width: 3, height: 2, channels: 4 } });
  if (format === 'jpeg') return pipeline.jpeg({ quality: 90 }).toBuffer();
  if (format === 'png') return pipeline.png().toBuffer();
  if (format === 'gif') return pipeline.gif().toBuffer();
  if (format === 'webp') return pipeline.webp({ lossless: true }).toBuffer();
  throw new Error(`Unsupported fixture format: ${format}`);
};

const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
};

const getPngChunkData = (bytes, wantedType) => {
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const chunkType = bytes.toString('ascii', offset + 4, offset + 8);
    if (chunkType === wantedType) return bytes.subarray(offset + 8, offset + 8 + length);
    offset += length + 12;
  }
  throw new Error(`PNG fixture has no ${wantedType} chunk`);
};

const getPngChunkTypes = (bytes) => {
  const types = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    types.push(type);
    offset += length + 12;
    if (type === 'IEND') break;
  }
  return types;
};

const removeGifLoopExtension = (bytes) => {
  const identifier = Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'ascii')]);
  const start = bytes.indexOf(identifier);
  if (start < 0) throw new Error('GIF fixture has no loop extension');

  let end = start + identifier.length;
  while (end < bytes.length) {
    const size = bytes[end];
    end += 1;
    if (size === 0) break;
    end += size;
  }
  if (end > bytes.length) throw new Error('GIF loop extension is malformed');
  return Buffer.concat([bytes.subarray(0, start), bytes.subarray(end)]);
};

const create16BitPng = () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 16;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 0x12, 0x34, 0xab, 0xcd]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};

const createApng = (framePng) => {
  const ihdr = getPngChunkData(framePng, 'IHDR');
  const frameData = getPngChunkData(framePng, 'IDAT');
  const animationControl = Buffer.alloc(8);
  animationControl.writeUInt32BE(2, 0);

  const frameControl = (sequence) => {
    const data = Buffer.alloc(26);
    data.writeUInt32BE(sequence, 0);
    data.writeUInt32BE(ihdr.readUInt32BE(0), 4);
    data.writeUInt32BE(ihdr.readUInt32BE(4), 8);
    data.writeUInt16BE(1, 20);
    data.writeUInt16BE(10, 22);
    return data;
  };
  const frameDataChunk = Buffer.alloc(frameData.length + 4);
  frameDataChunk.writeUInt32BE(2, 0);
  frameData.copy(frameDataChunk, 4);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('acTL', animationControl),
    pngChunk('fcTL', frameControl(0)),
    pngChunk('IDAT', frameData),
    pngChunk('fcTL', frameControl(1)),
    pngChunk('fdAT', frameDataChunk),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};

const createExifGpsJpeg = async () => {
  const jpeg = await createStaticImage('jpeg');
  const tiff = Buffer.alloc(56 + Buffer.byteLength('ASCII\0\0\0GPS-SENTINEL\0'));
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(6, 18);
  tiff.writeUInt16LE(0x8825, 22);
  tiff.writeUInt16LE(4, 24);
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt32LE(38, 30);
  tiff.writeUInt32LE(0, 34);
  tiff.writeUInt16LE(1, 38);
  tiff.writeUInt16LE(0x001b, 40);
  tiff.writeUInt16LE(7, 42);
  const gpsMethod = Buffer.from('ASCII\0\0\0GPS-SENTINEL\0', 'ascii');
  tiff.writeUInt32LE(gpsMethod.length, 44);
  tiff.writeUInt32LE(56, 48);
  tiff.writeUInt32LE(0, 52);
  gpsMethod.copy(tiff, 56);

  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const segment = Buffer.alloc(payload.length + 4);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(payload.length + 2, 2);
  payload.copy(segment, 4);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
};

before(async () => {
  VALID_IMAGE = await sharp({
    create: {
      width: 1,
      height: 1,
      channels: 4,
      background: { r: 20, g: 40, b: 60, alpha: 1 },
    },
  }).png().toBuffer();
});

const makeResponse = () => ({
  headers: {},
  statusCode: null,
  body: null,
  setHeader(name, value) {
    this.headers[name] = value;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const makeStorage = (overrides = {}) => {
  const publicObjects = new Map();
  let stagingExists = true;
  const notFound = () => {
    const error = new Error('Object not found');
    error.name = 'NotFound';
    error.$metadata = { httpStatusCode: 404 };
    return error;
  };
  return {
    presign: async () => 'https://r2.example/signed-upload',
    headStaging: async () => {
      if (!stagingExists) throw notFound();
      return { ContentLength: VALID_IMAGE.length, ContentType: 'image/png' };
    },
    readStagingImage: async () => VALID_IMAGE,
    deleteStaging: async () => { stagingExists = false; },
    putPublic: async ({
      key,
      bytes,
      contentType,
      sha256,
      stagingKeyHash,
      sanitizerVersion,
    }) => {
      if (publicObjects.has(key)) {
        const error = new Error('Precondition failed');
        error.name = 'PreconditionFailed';
        error.$metadata = { httpStatusCode: 412 };
        throw error;
      }
      publicObjects.set(key, {
        bytes,
        ContentLength: bytes.length,
        ContentType: contentType,
        Metadata: {
          sha256,
          stagingkeysha256: stagingKeyHash,
          sanitizerversion: sanitizerVersion,
        },
      });
    },
    headPublic: async (key) => {
      const object = publicObjects.get(key);
      if (!object) throw notFound();
      return object;
    },
    readPublicImage: async (key) => publicObjects.get(key).bytes,
    deletePublic: async (key) => {
      if (!publicObjects.has(key)) throw notFound();
      publicObjects.delete(key);
    },
    publicKey: (key) => key.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?=\.(jpg|jpeg|png|gif|webp)$)/i,
      PUBLIC_IMAGE_ID,
    ),
    publicUrl: (key) => `https://images.nexa-strike.com/${key}`,
    ...overrides,
  };
};

const makeExistingPublicStorage = (overrides = {}) => makeStorage({
  headPublic: async () => ({ ContentLength: VALID_IMAGE.length, ContentType: 'image/png' }),
  ...overrides,
});

const defaultRpc = async (name, args = {}) => {
  if (name === 'consume_r2_upload_rate_limit') return { data: true, error: null };
  throw new Error(`Unexpected RPC: ${name}`);
};

const runHandler = async ({
  body,
  env = ENV,
  role = 'admin',
  banned = false,
  profileStatus = 'resolved',
  authorization = 'Bearer valid-token',
  storage = makeStorage(),
  storageFactory = () => storage,
  rpc = defaultRpc,
  consumeRateLimit,
  validatePublicImage,
} = {}) => {
  const handler = createMediaHandler({
    env,
    createSupabaseClient: () => ({
      auth: {
        getUser: async (token) => (
          token === 'valid-token'
            ? { data: { user: { id: USER_ID } }, error: null }
            : { data: { user: null }, error: new Error('invalid') }
        ),
      },
      rpc: async (name, args) => {
        if (name === 'get_my_profile') {
          return {
            data: profileStatus === 'resolved'
              ? { status: 'resolved', profile: { id: 1, role, banned } }
              : { status: profileStatus, profile: null },
            error: null,
          };
        }
        return rpc(name, args);
      },
    }),
    createStorage: storageFactory,
    consumeRateLimit,
    validatePublicImage,
  });
  const req = { method: 'POST', headers: { authorization }, body };
  const res = makeResponse();
  await handler(req, res);
  return { res, storage };
};

const trackStorageCalls = (storage) => {
  const methods = [
    'headStaging',
    'readStagingImage',
    'putPublic',
    'headPublic',
    'readPublicImage',
    'deleteStaging',
    'deletePublic',
  ];
  const calls = Object.fromEntries(methods.map((method) => [method, 0]));
  for (const method of methods) {
    const operation = storage[method];
    storage[method] = async (...args) => {
      calls[method] += 1;
      return operation(...args);
    };
  }
  return calls;
};

const captureMediaLogs = async (operation) => {
  const entries = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args) => entries.push({ level: 'warn', args });
  console.error = (...args) => entries.push({ level: 'error', args });
  try {
    const result = await operation();
    return { result, entries };
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
};

const assertRecoveryEvent = (entries, event) => {
  const matches = entries.filter(({ args }) => args[1]?.event === event);
  assert.equal(matches.length, 1);
  return matches[0].args[1];
};

test('rejects uploads without a verified Supabase token', async () => {
  const { res } = await runHandler({ body: { action: 'presign' }, authorization: '' });
  assert.equal(res.statusCode, 401);
});

test('rejects restricted uploads from non-admin profiles', async () => {
  const { res } = await runHandler({
    role: 'user',
    body: { action: 'presign', kind: 'map', extension: '.png', contentType: 'image/png', size: 10 },
  });
  assert.equal(res.statusCode, 403);
});

test('rejects banned profiles before accessing the rate limiter', async () => {
  let rateLimitCalls = 0;
  const { res } = await runHandler({
    banned: true,
    consumeRateLimit: async () => { rateLimitCalls += 1; return true; },
    body: { action: 'presign', kind: 'map', extension: '.png', contentType: 'image/png', size: 10 },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(rateLimitCalls, 0);
});

test('rejects a valid Auth session whose profile needs reconciliation', async () => {
  const { res } = await runHandler({
    profileStatus: 'reconciliation_required',
    body: {
      action: 'presign',
      kind: 'clip',
      extension: '.png',
      contentType: 'image/png',
      size: 10,
    },
  });
  assert.equal(res.statusCode, 403);
});

test('creates a short-lived URL for an authenticated map image with fixed constraints', async () => {
  let presigned;
  const { res } = await runHandler({
    body: {
      action: 'presign',
      kind: 'map',
      extension: '.png',
      contentType: 'image/png',
      size: VALID_IMAGE.length,
      filename: '../../untrusted.png',
    },
    storage: makeStorage({
      presign: async (input) => {
        presigned = input;
        return 'https://r2.example/signed-upload';
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.uploadUrl, 'https://r2.example/signed-upload');
  assert.match(res.body.key, new RegExp(`^maps/${USER_ID}/[0-9a-f-]{36}\\.png$`));
  assert.equal(res.body.headers['Content-Type'], 'image/png');
  assert.equal(res.body.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.headers['If-None-Match'], '*');
  assert.equal(presigned.size, VALID_IMAGE.length);
  assert.equal(res.body.expiresIn, UPLOAD_URL_TTL_SECONDS);
});

test('rejects unsupported extensions and oversized images before presigning', async () => {
  let presignCalls = 0;
  const storage = makeStorage({ presign: async () => { presignCalls += 1; return 'unused'; } });
  const invalidType = await runHandler({
    storage,
    body: { action: 'presign', kind: 'map', extension: '.svg', contentType: 'image/svg+xml', size: 20 },
  });
  assert.equal(invalidType.res.statusCode, 400);

  const oversized = await runHandler({
    storage,
    body: {
      action: 'presign',
      kind: 'map',
      extension: '.png',
      contentType: 'image/png',
      size: 50 * 1024 * 1024 + 1,
    },
  });
  assert.equal(oversized.res.statusCode, 400);
  assert.equal(presignCalls, 0);
});

test('accepts the exact 50 MiB limit and signs that exact length', async () => {
  let signedSize;
  const { res } = await runHandler({
    body: {
      action: 'presign',
      kind: 'map',
      extension: '.png',
      contentType: 'image/png',
      size: 50 * 1024 * 1024,
    },
    storage: makeStorage({
      presign: async ({ size }) => {
        signedSize = size;
        return 'https://r2.example/signed-upload';
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(signedSize, 50 * 1024 * 1024);
});

test('requires a valid map id for utility uploads', async () => {
  const { res } = await runHandler({
    body: { action: 'presign', kind: 'utility', extension: '.png', contentType: 'image/png', size: 10 },
  });
  assert.equal(res.statusCode, 400);
});

test('verifies the full image and metadata before returning its public URL', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  let deletes = 0;
  const rpcCalls = [];
  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  assert.equal(res.statusCode, 200);
  assert.notEqual(res.body.key, key);
  assert.equal(res.body.url, `https://images.nexa-strike.com/${res.body.key}`);
  assert.deepEqual(res.body.r2Cleanup, { status: 'not_performed' });
  assert.equal(deletes, 0);
  assert.deepEqual(rpcCalls, []);
});

for (const [format, contentType] of [
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
]) {
  test(`re-encodes static ${format.toUpperCase()} images without source metadata`, async () => {
    const source = await createStaticImage(format);
    const cleaned = await sanitizeImage(source, contentType);
    const metadata = await sharp(cleaned.bytes).metadata();

    assert.equal(metadata.format, format);
    assert.equal(metadata.width, 3);
    assert.equal(metadata.height, 2);
    assert.equal(cleaned.contentType, contentType);
    assert.equal(cleaned.size, cleaned.bytes.length);
    assert.ok(cleaned.size > 0 && cleaned.size <= MAX_IMAGE_SIZE);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.icc, undefined);
    assert.equal(metadata.iptc, undefined);
    assert.equal(metadata.xmp, undefined);
  });
}

test('applies EXIF orientation and removes GPS and other source metadata', async () => {
  const source = await createExifGpsJpeg();
  const sourceMetadata = await sharp(source).metadata();
  assert.equal(sourceMetadata.orientation, 6);
  assert.ok(sourceMetadata.exif.includes(Buffer.from('GPS-SENTINEL')));

  const cleaned = await sanitizeImage(source, 'image/jpeg');
  const cleanedMetadata = await sharp(cleaned.bytes).metadata();
  assert.equal(cleanedMetadata.width, 2);
  assert.equal(cleanedMetadata.height, 3);
  assert.equal(cleanedMetadata.orientation, undefined);
  assert.equal(cleanedMetadata.exif, undefined);
  assert.equal(cleanedMetadata.icc, undefined);
  assert.equal(cleanedMetadata.iptc, undefined);
  assert.equal(cleanedMetadata.xmp, undefined);
});

test('removes PNG density and ancillary metadata while keeping alpha transparency', async () => {
  const source = await sharp(Buffer.from([
    255, 0, 0, 0, 0, 255, 0, 255,
  ]), { raw: { width: 2, height: 1, channels: 4 } })
    .png({ palette: true })
    .withMetadata({ density: 300 })
    .withExif({ IFD0: { ImageDescription: 'PNG-EXIF-SENTINEL' } })
    .toBuffer();
  const sourceMetadata = await sharp(source).metadata();
  assert.equal(sourceMetadata.density, 300);
  assert.ok(sourceMetadata.exif);

  const cleaned = await sanitizeImage(source, 'image/png');
  const cleanedMetadata = await sharp(cleaned.bytes).metadata();
  const pixels = await sharp(cleaned.bytes).ensureAlpha().raw().toBuffer();
  assert.notEqual(cleanedMetadata.density, 300);
  assert.equal(getPngChunkTypes(cleaned.bytes).includes('pHYs'), false);
  assert.equal(cleanedMetadata.exif, undefined);
  assert.equal(cleanedMetadata.hasAlpha, true);
  assert.equal(pixels[3], 0);
  assert.equal(pixels[7], 255);
});

for (const format of ['gif', 'webp']) {
  test(`preserves animated ${format.toUpperCase()} frames, timing, loop, and dimensions`, async () => {
    const frames = Buffer.from([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 0, 255,
      255, 0, 255, 255, 0, 255, 255, 255,
      255, 255, 255, 255, 0, 0, 0, 255,
    ]);
    const source = await sharp(frames, {
      raw: { width: 2, height: 4, channels: 4, pageHeight: 2 },
    })[format]({ delay: [100, 200], loop: 3 }).toBuffer();
    const cleaned = await sanitizeImage(source, `image/${format}`);
    const metadata = await sharp(cleaned.bytes, { animated: true }).metadata();

    assert.equal(metadata.pages, 2);
    assert.equal(metadata.width, 2);
    assert.equal(metadata.pageHeight, 2);
    assert.deepEqual(metadata.delay, [100, 200]);
    assert.equal(metadata.loop, 3);
    assert.ok(cleaned.size <= MAX_IMAGE_SIZE);
    const { data, info } = await sharp(cleaned.bytes, { animated: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pageBytes = info.width * metadata.pageHeight * info.channels;
    assert.notDeepEqual(
      data.subarray(0, info.channels),
      data.subarray(pageBytes, pageBytes + info.channels),
    );
  });
}

test('rejects GIF animation when its loop behavior cannot be preserved', async () => {
  const frames = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
    255, 0, 255, 255, 0, 255, 255, 255,
    255, 255, 255, 255, 0, 0, 0, 255,
  ]);
  const sourceWithLoop = await sharp(frames, {
    raw: { width: 2, height: 4, channels: 4, pageHeight: 2 },
  }).gif({ delay: [100, 200], loop: 3 }).toBuffer();
  const source = removeGifLoopExtension(sourceWithLoop);

  await assert.rejects(
    sanitizeImage(source, 'image/gif'),
    (error) => error instanceof ImageSanitizationError
      && error.code === 'UNSUPPORTED_ANIMATION',
  );
});

test('rejects animations exceeding the 1000-frame limit', async () => {
  const frames = Buffer.alloc(1001 * 4);
  for (let index = 0; index < 1001; index += 1) {
    frames[index * 4] = (index * 73) % 256;
    frames[index * 4 + 1] = (index * 37) % 256;
    frames[index * 4 + 2] = (index * 101) % 256;
    frames[index * 4 + 3] = 255;
  }
  const source = await sharp(frames, {
    raw: { width: 1, height: 1001, channels: 4, pageHeight: 1 },
  }).webp({ lossless: true, delay: Array(1001).fill(10), loop: 0 }).toBuffer();

  assert.equal(await isValidImage(source, 'image/webp'), false);
  await assert.rejects(
    sanitizeImage(source, 'image/webp'),
    (error) => error instanceof ImageSanitizationError
      && error.code === 'INVALID_IMAGE',
  );
});

test('rejects APNG and 16-bit PNG instead of publishing a lossy or partial re-encode', async () => {
  const apng = createApng(VALID_IMAGE);
  assert.equal((await sharp(apng).metadata()).format, 'png');
  assert.equal(await isValidImage(apng, 'image/png'), false);
  await assert.rejects(
    sanitizeImage(apng, 'image/png'),
    (error) => error instanceof ImageSanitizationError
      && error.code === 'UNSUPPORTED_ANIMATION',
  );

  const sixteenBitPng = create16BitPng();
  assert.equal((await sharp(sixteenBitPng).metadata()).depth, 'ushort');
  await assert.rejects(
    sanitizeImage(sixteenBitPng, 'image/png'),
    (error) => error instanceof ImageSanitizationError
      && error.code === 'UNSUPPORTED_BIT_DEPTH'
      && error.statusCode === 415,
  );
});

test('publishes only the sanitized bytes and hashes the final buffer', async () => {
  const source = await createExifGpsJpeg();
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.jpg`;
  const storage = makeStorage();
  const putPublic = storage.putPublic;
  let published;
  storage.headStaging = async () => ({
    ContentLength: source.length,
    ContentType: 'image/jpeg',
  });
  storage.readStagingImage = async () => source;
  storage.putPublic = async (input) => {
    published = input;
    return putPublic(input);
  };

  const { res } = await runHandler({ body: { action: 'complete', key }, storage });
  assert.equal(res.statusCode, 200);
  assert.ok(published);
  assert.notDeepEqual(published.bytes, source);
  assert.equal(published.contentType, 'image/jpeg');
  assert.equal(
    published.sha256,
    createHash('sha256').update(published.bytes).digest('hex'),
  );
  assert.equal(published.sanitizerVersion, IMAGE_SANITIZER_VERSION);
  const publishedMetadata = await sharp(published.bytes).metadata();
  assert.equal(publishedMetadata.exif, undefined);
  assert.equal(publishedMetadata.orientation, undefined);
});

test('rejects a re-encoded image over 50 MiB without publishing or deleting anything', async () => {
  const width = 4000;
  const height = 5000;
  const raw = Buffer.alloc(width * height * 3);
  let state = 0x9e3779b9;
  for (let index = 0; index < raw.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    raw[index] = state >>> 24;
  }
  const source = await sharp(raw, {
    raw: { width, height, channels: 3 },
  }).jpeg({ quality: 85, chromaSubsampling: '4:4:4' }).toBuffer();
  assert.ok(source.length < MAX_IMAGE_SIZE);

  let publicWrites = 0;
  let deletes = 0;
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.jpg`;
  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      headStaging: async () => ({ ContentLength: source.length, ContentType: 'image/jpeg' }),
      readStagingImage: async () => source,
      putPublic: async () => { publicWrites += 1; },
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
  });

  assert.equal(res.statusCode, 413);
  assert.equal(res.body.code, 'OUTPUT_TOO_LARGE');
  assert.deepEqual(res.body.r2Cleanup, { status: 'not_performed' });
  assert.equal(publicWrites, 0);
  assert.equal(deletes, 0);
});

test('uses a stable, opaque public key and supports complete retries', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage();
  const putPublic = storage.putPublic;
  let putCalls = 0;
  storage.putPublic = async (...args) => {
    putCalls += 1;
    return putPublic(...args);
  };
  const { result: [first, retry], entries } = await captureMediaLogs(async () => {
    const first = await runHandler({ body: { action: 'complete', key }, storage });
    const retry = await runHandler({ body: { action: 'complete', key }, storage });
    return [first, retry];
  });
  assert.equal(first.res.statusCode, 200);
  assert.equal(retry.res.statusCode, 200);
  assert.equal(retry.res.body.key, first.res.body.key);
  assert.notEqual(retry.res.body.key, key);
  assert.deepEqual(retry.res.body, {
    key: first.res.body.key,
    url: `https://images.nexa-strike.com/${first.res.body.key}`,
    r2Cleanup: { status: 'not_performed' },
  });
  assert.equal(putCalls, 2);
  assert.deepEqual(entries, []);
});

test('does not accept an older published object without the sanitizer marker', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const stagingKeyHash = createHash('sha256').update(key).digest('hex');
  let publicReads = 0;
  const missing = new Error('Object not found');
  missing.name = 'NotFound';
  missing.$metadata = { httpStatusCode: 404 };
  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      headStaging: async () => { throw missing; },
      headPublic: async () => ({
        ContentLength: VALID_IMAGE.length,
        ContentType: 'image/png',
        Metadata: {
          sha256: createHash('sha256').update(VALID_IMAGE).digest('hex'),
          stagingkeysha256: stagingKeyHash,
        },
      }),
      readPublicImage: async () => { publicReads += 1; return VALID_IMAGE; },
    }),
  });

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.r2Cleanup.status, 'not_performed');
  assert.equal(publicReads, 0);
});

test('keeps staged uploads retryable when the public write fails', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage();
  const putPublic = storage.putPublic;
  const rpcCalls = [];
  let deletes = 0;
  const deleteStaging = storage.deleteStaging;
  const deletePublic = storage.deletePublic;
  storage.deleteStaging = async (...args) => {
    deletes += 1;
    return deleteStaging(...args);
  };
  storage.deletePublic = async (...args) => {
    deletes += 1;
    return deletePublic(...args);
  };
  let attempts = 0;
  storage.putPublic = async (input) => {
    attempts += 1;
    if (attempts === 1) throw new Error('temporary R2 failure');
    return putPublic(input);
  };

  const failed = await runHandler({
    body: { action: 'complete', key },
    storage,
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  const retry = await runHandler({
    body: { action: 'complete', key },
    storage,
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  assert.equal(failed.res.statusCode, 503);
  assert.equal(failed.res.body.r2Cleanup.status, 'not_performed');
  assert.equal(retry.res.statusCode, 200);
  assert.equal(attempts, 2);
  assert.equal(deletes, 0);
  assert.deepEqual(rpcCalls, []);
});

test('keeps the normal public PUT and verification path unchanged', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage();
  const calls = trackStorageCalls(storage);
  const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
    body: { action: 'complete', key },
    storage,
  }));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    key: storage.publicKey(key),
    url: storage.publicUrl(storage.publicKey(key)),
    r2Cleanup: { status: 'not_performed' },
  });
  assert.deepEqual(calls, {
    headStaging: 1,
    readStagingImage: 1,
    putPublic: 1,
    headPublic: 1,
    readPublicImage: 1,
    deleteStaging: 0,
    deletePublic: 0,
  });
  assert.deepEqual(entries, []);
});

test('recovers an ambiguous PUT when the exact published bytes verify', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage();
  const writePublic = storage.putPublic;
  const inspectPublic = storage.headPublic;
  const inspectPublicBytes = storage.readPublicImage;
  const putError = Object.assign(new Error('private provider message'), {
    name: 'ServiceUnavailable',
    $metadata: { httpStatusCode: 503 },
  });
  storage.putPublic = async (input) => {
    await writePublic(input);
    throw putError;
  };
  const calls = trackStorageCalls(storage);
  const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
    body: { action: 'complete', key },
    storage,
  }));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    key: storage.publicKey(key),
    url: storage.publicUrl(storage.publicKey(key)),
    r2Cleanup: { status: 'not_performed' },
  });
  assert.deepEqual(calls, {
    headStaging: 1,
    readStagingImage: 1,
    putPublic: 1,
    headPublic: 1,
    readPublicImage: 1,
    deleteStaging: 0,
    deletePublic: 0,
  });

  const expected = await sanitizeImage(VALID_IMAGE, 'image/png');
  const storedMetadata = await inspectPublic(res.body.key);
  const storedBytes = await inspectPublicBytes(res.body.key);
  assert.deepEqual(storedBytes, expected.bytes);
  assert.equal(
    storedMetadata.Metadata.sha256,
    createHash('sha256').update(storedBytes).digest('hex'),
  );
  const event = assertRecoveryEvent(entries, 'PUT_ERROR_PUBLIC_VERIFIED');
  assert.equal(event.initialErrorClass, 'http_5xx');
  assert.equal(event.initialProviderStatus, 503);
  assert.equal(event.verificationResult, 'valid');
  assert.doesNotMatch(JSON.stringify(event), /private provider message|maps\/|123e4567|sha256/);
});

test('keeps an ambiguous PUT as 503 when the public object is absent', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage({
    putPublic: async () => {
      throw Object.assign(new Error('private provider message'), {
        $metadata: { httpStatusCode: 503 },
      });
    },
  });
  const calls = trackStorageCalls(storage);
  const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
    body: { action: 'complete', key },
    storage,
  }));

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, {
    error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
    r2Cleanup: { status: 'not_performed' },
  });
  assert.deepEqual(calls, {
    headStaging: 1,
    readStagingImage: 1,
    putPublic: 1,
    headPublic: 1,
    readPublicImage: 0,
    deleteStaging: 0,
    deletePublic: 0,
  });
  const event = assertRecoveryEvent(entries, 'PUT_ERROR_PUBLIC_MISSING');
  assert.equal(event.initialErrorClass, 'http_5xx');
  assert.equal(event.verificationResult, 'missing');
});

test('keeps ambiguous PUT failures closed for invalid public objects', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const stagingKeyHash = createHash('sha256').update(key).digest('hex');
  const sanitized = await sanitizeImage(VALID_IMAGE, 'image/png');
  const validPublicHash = createHash('sha256').update(sanitized.bytes).digest('hex');
  const mismatchBytes = Buffer.from('different public bytes');
  const mismatchHash = createHash('sha256').update(mismatchBytes).digest('hex');
  const metadata = {
    ContentLength: sanitized.bytes.length,
    ContentType: 'image/png',
    Metadata: {
      sha256: validPublicHash,
      stagingkeysha256: stagingKeyHash,
      sanitizerversion: IMAGE_SANITIZER_VERSION,
    },
  };
  const cases = [
    {
      name: 'MIME mismatch',
      headPublic: { ...metadata, ContentType: 'image/jpeg' },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 0,
    },
    {
      name: 'size mismatch',
      headPublic: { ...metadata, ContentLength: MAX_IMAGE_SIZE + 1 },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 0,
    },
    {
      name: 'declared length differs from public bytes',
      headPublic: { ...metadata, ContentLength: sanitized.bytes.length + 1 },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 1,
    },
    {
      name: 'missing sanitizer marker',
      headPublic: {
        ...metadata,
        Metadata: { ...metadata.Metadata, sanitizerversion: undefined },
      },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 0,
    },
    {
      name: 'incorrect sanitizer marker',
      headPublic: {
        ...metadata,
        Metadata: { ...metadata.Metadata, sanitizerversion: 'old-version' },
      },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 0,
    },
    {
      name: 'hash mismatch',
      headPublic: {
        ...metadata,
        ContentLength: mismatchBytes.length,
        Metadata: { ...metadata.Metadata, sha256: mismatchHash },
      },
      readPublicImage: async () => mismatchBytes,
      publicReads: 1,
    },
    {
      name: 'recalculated hash differs from declared metadata hash',
      headPublic: {
        ...metadata,
        Metadata: {
          ...metadata.Metadata,
          sha256: mismatchHash,
        },
      },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 1,
    },
    {
      name: 'image validator rejects public bytes',
      headPublic: metadata,
      readPublicImage: async () => sanitized.bytes,
      validatePublicImage: async () => false,
      publicReads: 1,
      validationCalls: 1,
    },
  ];

  for (const testCase of cases) {
    const storage = makeStorage({
      putPublic: async () => {
        throw Object.assign(new Error('private provider message'), {
          $metadata: { httpStatusCode: 503 },
        });
      },
      headPublic: async () => testCase.headPublic,
      readPublicImage: testCase.readPublicImage,
    });
    const calls = trackStorageCalls(storage);
    let validationCalls = 0;
    const validatePublicImage = testCase.validatePublicImage
      ? async (...args) => {
        validationCalls += 1;
        return testCase.validatePublicImage(...args);
      }
      : undefined;
    const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
      body: { action: 'complete', key },
      storage,
      validatePublicImage,
    }));

    assert.equal(res.statusCode, 503, testCase.name);
    assert.deepEqual(res.body, {
      error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
      r2Cleanup: { status: 'not_performed' },
    }, testCase.name);
    assert.equal(calls.putPublic, 1, testCase.name);
    assert.equal(calls.headPublic, 1, testCase.name);
    assert.equal(calls.readPublicImage, testCase.publicReads, testCase.name);
    assert.equal(calls.readStagingImage, 1, testCase.name);
    assert.equal(calls.deleteStaging, 0, testCase.name);
    assert.equal(calls.deletePublic, 0, testCase.name);
    assert.equal(validationCalls, testCase.validationCalls || 0, testCase.name);
    assertRecoveryEvent(entries, 'PUT_ERROR_PUBLIC_INVALID');
  }
});

test('keeps ambiguous PUT failures closed when public HEAD or GET fails', async (t) => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const putError = Object.assign(new Error('private PUT detail'), {
    $metadata: { httpStatusCode: 503 },
  });
  const publicMetadata = {
    ContentLength: VALID_IMAGE.length,
    ContentType: 'image/png',
    Metadata: {
      sha256: createHash('sha256').update(VALID_IMAGE).digest('hex'),
      stagingkeysha256: createHash('sha256').update(key).digest('hex'),
      sanitizerversion: IMAGE_SANITIZER_VERSION,
    },
  };
  const cases = [
    {
      name: 'HEAD error',
      headPublic: async () => {
        throw Object.assign(new Error('private HEAD detail'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        });
      },
      readPublicImage: async () => VALID_IMAGE,
      publicReads: 0,
      verificationClass: 'http_4xx',
      verificationStatus: 403,
    },
    {
      name: 'GET error',
      headPublic: async () => publicMetadata,
      readPublicImage: async () => {
        throw Object.assign(new Error('private GET detail'), {
          name: 'ServiceUnavailable',
          $metadata: { httpStatusCode: 503 },
        });
      },
      publicReads: 1,
      verificationClass: 'http_5xx',
      verificationStatus: 503,
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const storage = makeStorage({
        putPublic: async () => { throw putError; },
        headPublic: testCase.headPublic,
        readPublicImage: testCase.readPublicImage,
      });
      const calls = trackStorageCalls(storage);
      const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
        body: { action: 'complete', key },
        storage,
      }));

      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.body, {
        error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
        r2Cleanup: { status: 'not_performed' },
      });
      assert.equal(calls.putPublic, 1);
      assert.equal(calls.headPublic, 1);
      assert.equal(calls.readPublicImage, testCase.publicReads);
      assert.equal(calls.readStagingImage, 1);
      assert.equal(calls.deleteStaging, 0);
      assert.equal(calls.deletePublic, 0);
      const event = assertRecoveryEvent(entries, 'PUT_ERROR_PUBLIC_UNVERIFIABLE');
      assert.equal(event.initialErrorClass, 'http_5xx');
      assert.equal(event.initialProviderStatus, 503);
      assert.equal(event.verificationErrorClass, testCase.verificationClass);
      assert.equal(event.verificationProviderStatus, testCase.verificationStatus);
      assert.doesNotMatch(
        JSON.stringify(event),
        /private PUT detail|private HEAD detail|private GET detail|maps\/|123e4567|sha256/,
      );
    });
  }
});

test('preserves the existing PUT 412 verification behavior', async (t) => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const sanitized = await sanitizeImage(VALID_IMAGE, 'image/png');
  const sha256 = createHash('sha256').update(sanitized.bytes).digest('hex');
  const metadata = {
    ContentLength: sanitized.bytes.length,
    ContentType: 'image/png',
    Metadata: {
      sha256,
      stagingkeysha256: createHash('sha256').update(key).digest('hex'),
      sanitizerversion: IMAGE_SANITIZER_VERSION,
    },
  };
  const invalidPublicBytes = Buffer.from(sanitized.bytes);
  invalidPublicBytes[0] ^= 1;
  const preconditionFailed = Object.assign(new Error('private PUT detail'), {
    name: 'PreconditionFailed',
    $metadata: { httpStatusCode: 412 },
  });
  const cases = [
    {
      name: 'invalid public object',
      headPublic: async () => metadata,
      readPublicImage: async () => invalidPublicBytes,
      publicReads: 1,
      response: {
        statusCode: 503,
        body: {
          error: 'Could not verify published image; no R2 cleanup was performed',
          r2Cleanup: { status: 'not_performed' },
        },
      },
    },
    {
      name: 'HEAD error',
      headPublic: async () => {
        throw Object.assign(new Error('private HEAD detail'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        });
      },
      readPublicImage: async () => sanitized.bytes,
      publicReads: 0,
      response: {
        statusCode: 503,
        body: {
          error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
          r2Cleanup: { status: 'not_performed' },
        },
      },
    },
    {
      name: 'GET error',
      headPublic: async () => metadata,
      readPublicImage: async () => {
        throw Object.assign(new Error('private GET detail'), {
          name: 'ServiceUnavailable',
          $metadata: { httpStatusCode: 503 },
        });
      },
      publicReads: 1,
      response: {
        statusCode: 503,
        body: {
          error: 'Could not publish or verify uploaded image; no R2 cleanup was performed',
          r2Cleanup: { status: 'not_performed' },
        },
      },
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const storage = makeStorage({
        putPublic: async () => { throw preconditionFailed; },
        headPublic: testCase.headPublic,
        readPublicImage: testCase.readPublicImage,
      });
      const calls = trackStorageCalls(storage);
      const { result: { res }, entries } = await captureMediaLogs(() => runHandler({
        body: { action: 'complete', key },
        storage,
      }));

      assert.equal(res.statusCode, testCase.response.statusCode);
      assert.deepEqual(res.body, testCase.response.body);
      assert.equal(calls.putPublic, 1);
      assert.equal(calls.headPublic, 1);
      assert.equal(calls.readPublicImage, testCase.publicReads);
      assert.equal(calls.readStagingImage, 1);
      assert.equal(calls.deleteStaging, 0);
      assert.equal(calls.deletePublic, 0);
      assert.equal(
        entries.some(({ args }) => args[1]?.event?.startsWith('PUT_ERROR_PUBLIC_')),
        false,
      );
    });
  }
});

test('does not request cleanup for an invalid published image', async () => {
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const storage = makeStorage();
  let deletes = 0;
  const rpcCalls = [];
  storage.readPublicImage = async () => Buffer.from('corrupt copy');
  storage.deleteStaging = async () => { deletes += 1; };
  storage.deletePublic = async () => { deletes += 1; };

  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage,
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.r2Cleanup.status, 'not_performed');
  assert.equal(deletes, 0);
  assert.deepEqual(rpcCalls, []);
});

test('rejects dimensions beyond the decoded-pixel limit and truncated image data', async () => {
  const oversizedDimensions = Buffer.from(VALID_IMAGE);
  oversizedDimensions.writeUInt32BE(MAX_IMAGE_PIXELS + 1, 16);
  oversizedDimensions.writeUInt32BE(1, 20);
  const truncated = VALID_IMAGE.subarray(0, Math.floor(VALID_IMAGE.length / 2));
  assert.equal(await isValidImage(oversizedDimensions, 'image/png'), false);
  assert.equal(await isValidImage(truncated, 'image/png'), false);
});

test('rejects malformed or mislabeled image content without cleanup', async () => {
  let deletes = 0;
  let publicWrites = 0;
  const rpcCalls = [];
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const corruptImage = Buffer.concat([VALID_IMAGE.subarray(0, 8), Buffer.from('not-png-data')]);
  const malformed = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      putPublic: async () => { publicWrites += 1; },
      readStagingImage: async () => corruptImage,
      headStaging: async () => ({
        ContentLength: corruptImage.length,
        ContentType: 'image/png',
      }),
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  assert.equal(malformed.res.statusCode, 400);
  assert.equal(malformed.res.body.r2Cleanup.status, 'not_performed');
  assert.equal(deletes, 0);
  assert.equal(publicWrites, 0);

  const mislabeled = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      putPublic: async () => { publicWrites += 1; },
      headStaging: async () => ({
        ContentLength: VALID_IMAGE.length,
        ContentType: 'image/jpeg',
      }),
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return defaultRpc(name, args);
    },
  });
  assert.equal(mislabeled.res.statusCode, 400);
  assert.equal(publicWrites, 0);
  assert.equal(deletes, 0);
  assert.deepEqual(rpcCalls, []);
});

test('rejects a body whose downloaded length differs from R2 metadata', async () => {
  let deletes = 0;
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      headStaging: async () => ({
        ContentLength: VALID_IMAGE.length + 1,
        ContentType: 'image/png',
      }),
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.r2Cleanup.status, 'not_performed');
  assert.equal(deletes, 0);
});

test('rejects oversized staged objects before reading or publishing them', async () => {
  let downloaded = false;
  let published = false;
  let deletes = 0;
  const key = `maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const { res } = await runHandler({
    body: { action: 'complete', key },
    storage: makeStorage({
      headStaging: async () => ({
        ContentLength: 50 * 1024 * 1024 + 1,
        ContentType: 'image/png',
      }),
      readStagingImage: async () => { downloaded = true; return VALID_IMAGE; },
      putPublic: async () => { published = true; },
      deleteStaging: async () => { deletes += 1; },
      deletePublic: async () => { deletes += 1; },
    }),
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.r2Cleanup.status, 'not_performed');
  assert.equal(downloaded, false);
  assert.equal(published, false);
  assert.equal(deletes, 0);
});

test('rejects uploads whose key belongs to another authenticated user', async () => {
  const { res } = await runHandler({
    body: {
      action: 'complete',
      key: 'maps/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/123e4567-e89b-42d3-a456-426614174001.png',
    },
  });
  assert.equal(res.statusCode, 403);
});

test('queues canonical public-image deletion without deleting the object inline', async () => {
  const url = `https://images.nexa-strike.com/maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  const rpcCalls = [];
  let storageCreations = 0;
  let deletes = 0;
  const storage = makeStorage({
    deleteStaging: async () => { deletes += 1; },
    deletePublic: async () => { deletes += 1; },
  });
  const { res } = await runHandler({
    body: { action: 'delete', url },
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return {
        data: { status: 'pending', request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
        error: null,
      };
    },
    storageFactory: () => {
      storageCreations += 1;
      return storage;
    },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    status: 'pending',
    requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    deleted: false,
    r2Cleanup: { status: 'pending' },
  });
  assert.deepEqual(rpcCalls, [{
    name: 'request_r2_image_deletion',
    args: { p_url: url },
  }]);
  assert.equal(storageCreations, 0);
  assert.equal(deletes, 0);
});

test('enforces image ownership through the authenticated deletion RPC', async () => {
  let storageCreations = 0;
  const { res } = await runHandler({
    role: 'user',
    body: {
      action: 'delete',
      url: 'https://images.nexa-strike.com/clips/images/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/123e4567-e89b-42d3-a456-426614174001.png',
    },
    rpc: async (name, args) => {
      assert.equal(name, 'request_r2_image_deletion');
      assert.equal(args.p_url.includes('/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/'), true);
      return { data: null, error: { code: '42501' } };
    },
    storageFactory: () => {
      storageCreations += 1;
      return makeStorage();
    },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(storageCreations, 0);
});

test('Preview deployments refuse to publish images without creating R2 storage', async () => {
  let storageCreations = 0;
  const env = { ...ENV, VERCEL_ENV: 'preview' };
  const storageFactory = () => {
    storageCreations += 1;
    throw new Error('Preview requests must not initialize R2');
  };

  for (const body of [
    {
      action: 'presign',
      kind: 'clip',
      extension: '.png',
      contentType: 'image/png',
      size: VALID_IMAGE.length,
    },
    {
      action: 'complete',
      key: `clips/images/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`,
    },
  ]) {
    const { res } = await runHandler({ body, env, role: 'user', storageFactory });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 'R2_PREVIEW_PUBLICATION_DISABLED');
  }

  assert.equal(storageCreations, 0);
});

test('rejects non-canonical or foreign public URLs without contacting the deletion RPC', async () => {
  let rpcCalls = 0;
  for (const url of [
    `https://images.nexa-strike.com/maps/${USER_ID}/123e4567-e89b-42d3-a456-42661417400%31.png`,
    `https://foreign.example.test/maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`,
    'https://images.nexa-strike.com/unrecognized/image.png',
  ]) {
    const { res } = await runHandler({
      body: { action: 'delete', url },
      rpc: async () => {
        rpcCalls += 1;
        return { data: { status: 'pending' }, error: null };
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'Invalid public image URL');
  }
  assert.equal(rpcCalls, 0);
});

test("discards only the authenticated user's staged upload", async () => {
  const key = `clips/images/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`;
  let stagingDeletes = 0;
  let publicDeletes = 0;
  let storageCreations = 0;
  const storage = makeStorage({
    deleteStaging: async (deletedKey) => {
      assert.equal(deletedKey, key);
      stagingDeletes += 1;
    },
    deletePublic: async () => { publicDeletes += 1; },
  });
  const { res } = await runHandler({
    role: 'user',
    body: { action: 'discard', key },
    storageFactory: () => {
      storageCreations += 1;
      return storage;
    },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    deleted: true,
    r2Cleanup: { status: 'completed' },
  });
  assert.equal(storageCreations, 1);
  assert.equal(stagingDeletes, 1);
  assert.equal(publicDeletes, 0);
});

test('does not initialize R2 for a staged upload owned by another user', async () => {
  let storageCreations = 0;
  const { res } = await runHandler({
    role: 'user',
    body: {
      action: 'discard',
      key: 'clips/images/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/123e4567-e89b-42d3-a456-426614174001.png',
    },
    storageFactory: () => {
      storageCreations += 1;
      return makeStorage();
    },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(storageCreations, 0);
});

test('treats a missing staged upload as an idempotent discard', async () => {
  const missing = new Error('Object not found');
  missing.name = 'NoSuchKey';
  missing.$metadata = { httpStatusCode: 404 };
  const { res } = await runHandler({
    role: 'user',
    body: {
      action: 'discard',
      key: `clips/images/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`,
    },
    storage: makeStorage({ deleteStaging: async () => { throw missing; } }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.r2Cleanup.status, 'completed');
});

test('does not report a deletion request as successful when the RPC fails', async () => {
  const { res } = await runHandler({
    body: {
      action: 'delete',
      url: `https://images.nexa-strike.com/maps/${USER_ID}/123e4567-e89b-42d3-a456-426614174001.png`,
    },
    rpc: async () => ({ data: null, error: { code: '08006' } }),
  });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, 'Could not request image deletion');
});

test('rejects discard keys that are not valid staged uploads', async () => {
  let rpcCalls = 0;
  let storageCreations = 0;
  const { res } = await runHandler({
    body: { action: 'discard', key: '../public/image.png' },
    rpc: async () => {
      rpcCalls += 1;
      return { data: null, error: null };
    },
    storageFactory: () => {
      storageCreations += 1;
      return makeStorage();
    },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(rpcCalls, 0);
  assert.equal(storageCreations, 0);
});

test('enforces the rate limit across separate handler instances', async () => {
  let sharedCounter = 0;
  const sharedRpc = async (name) => {
    if (name === 'consume_r2_upload_rate_limit') {
      sharedCounter += 1;
      return { data: sharedCounter <= 10, error: null };
    }
    return defaultRpc(name);
  };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await runHandler({
      rpc: sharedRpc,
      body: {
        action: 'presign',
        kind: 'map',
        extension: '.png',
        contentType: 'image/png',
        size: VALID_IMAGE.length,
      },
    });
    assert.equal(result.res.statusCode, 200);
  }
  const limited = await runHandler({
    rpc: sharedRpc,
    body: {
      action: 'presign',
      kind: 'map',
      extension: '.png',
      contentType: 'image/png',
      size: VALID_IMAGE.length,
    },
  });
  assert.equal(limited.res.statusCode, 429);
  assert.equal(sharedCounter, 11);
});

test('fails closed when the global limiter is unavailable', async () => {
  const { res } = await runHandler({
    consumeRateLimit: async () => { throw new Error('database unavailable'); },
    body: {
      action: 'presign',
      kind: 'map',
      extension: '.png',
      contentType: 'image/png',
      size: VALID_IMAGE.length,
    },
  });
  assert.equal(res.statusCode, 503);
});
