const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const zlib = require('node:zlib');
const sharp = require('sharp');
const {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} = require('@aws-sdk/client-s3');
const {
  getReferences,
  getStorageReference,
  getStoredImageType,
  isSafeStorageKey,
  migrateObject,
  resolveSupabaseUrl,
  run,
} = require('./migrate-supabase-images');
const { IMAGE_SANITIZER_VERSION } = require('../server/media/_r2');
const { sanitizeImage } = require('../server/media/_image');

let PNG;
const EXPECTED_SUPABASE_URL = 'https://zcgsecvulnijmimjvetk.supabase.co';
const IMAGE_PIXELS = Buffer.from([
  255, 0, 0, 255, 0, 255, 0, 255,
  0, 0, 255, 255, 255, 255, 0, 255,
  255, 0, 255, 255, 0, 255, 255, 255,
]);

before(async () => {
  PNG = await sharp({
    create: {
      width: 1,
      height: 1,
      channels: 4,
      background: { r: 20, g: 40, b: 60, alpha: 1 },
    },
  }).png().toBuffer();
});

const createStaticImage = async (format) => {
  const pipeline = sharp(IMAGE_PIXELS, {
    raw: { width: 2, height: 3, channels: 4 },
  });
  if (format === 'jpeg') return pipeline.jpeg({ quality: 90 }).toBuffer();
  if (format === 'png') return pipeline.png().toBuffer();
  if (format === 'webp') return pipeline.webp({ lossless: true }).toBuffer();
  throw new Error(`Unsupported fixture format: ${format}`);
};

const createExifGpsJpeg = async () => {
  const jpeg = await createStaticImage('jpeg');
  const gpsMethod = Buffer.from('ASCII\0\0\0GPS-SENTINEL\0', 'ascii');
  const tiff = Buffer.alloc(56 + gpsMethod.length);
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
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  Buffer.from(type, 'ascii').copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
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

const createAnimatedImage = async (format) => sharp(Buffer.from([
  255, 0, 0, 255, 0, 255, 0, 255,
  0, 0, 255, 255, 255, 255, 0, 255,
  255, 0, 255, 255, 0, 255, 255, 255,
  255, 255, 255, 255, 0, 0, 0, 255,
]), {
  raw: { width: 2, height: 4, channels: 4, pageHeight: 2 },
})[format]({ delay: [100, 200], loop: 3 }).toBuffer();

const createTooManyFramesWebp = async () => {
  const frames = Buffer.alloc(1001 * 4);
  for (let index = 0; index < 1001; index += 1) {
    frames[index * 4] = (index * 73) % 256;
    frames[index * 4 + 1] = (index * 37) % 256;
    frames[index * 4 + 2] = (index * 101) % 256;
    frames[index * 4 + 3] = 255;
  }
  return sharp(frames, {
    raw: { width: 1, height: 1001, channels: 4, pageHeight: 1 },
  }).webp({ lossless: true, delay: Array(1001).fill(10), loop: 0 }).toBuffer();
};

const makeSupabase = (options = {}) => {
  let updates = 0;
  return {
    get updates() { return updates; },
    storage: {
      from: () => ({
        download: async () => {
          if (options.downloadError) return { data: null, error: options.downloadError };
          return { data: new Blob([options.bytes || PNG]), error: null };
        },
      }),
    },
    from: () => {
      const query = {
        update: () => {
          updates += 1;
          return query;
        },
        eq: () => query,
        select: async () => ({ data: [{ id: 1 }], error: null }),
      };
      return query;
    },
  };
};

const makeS3 = (options = {}) => {
  const objects = new Map();
  const calls = [];
  let puts = 0;
  return {
    objects,
    calls,
    get puts() { return puts; },
    async send(command) {
      calls.push(command);
      if (command instanceof HeadObjectCommand) {
        const object = objects.get(command.input.Key);
        if (!object) {
          const error = new Error('not found');
          error.name = 'NotFound';
          error.$metadata = { httpStatusCode: 404 };
          throw error;
        }
        return {
          Metadata: object.metadata,
          ContentLength: object.bytes.length,
          ContentType: object.contentType,
        };
      }
      if (command instanceof PutObjectCommand) {
        if (options.putError) throw options.putError;
        if (command.input.IfNoneMatch === '*' && objects.has(command.input.Key)) {
          const error = new Error('Precondition failed');
          error.name = 'PreconditionFailed';
          error.$metadata = { httpStatusCode: 412 };
          throw error;
        }
        puts += 1;
        objects.set(command.input.Key, {
          bytes: Buffer.from(command.input.Body),
          metadata: command.input.Metadata,
          contentType: command.input.ContentType,
          contentLength: command.input.ContentLength,
        });
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const object = objects.get(command.input.Key);
        if (!object) throw new Error('object missing');
        return {
          Body: Readable.from([object.bytes]),
          Metadata: object.metadata,
          ContentType: object.contentType,
        };
      }
      if (command.constructor.name === 'DeleteObjectCommand') return {};
      throw new Error('Unexpected S3 command');
    },
  };
};

const migrationInput = (overrides = {}) => {
  const { sourceBytes = PNG, ...inputOverrides } = overrides;
  return {
    supabase: makeSupabase({ bytes: sourceBytes }),
    s3: makeS3(),
    bucket: 'maps',
    object: { key: 'mirage.png', size: sourceBytes.length, contentType: 'image/png' },
    references: [{
      table: 'maps',
      column: 'image_url',
      id: 1,
      oldUrl: `${EXPECTED_SUPABASE_URL}/storage/v1/object/public/maps/mirage.png`,
    }],
    config: { bucket: 'r2-images', publicUrl: 'https://images.example.com' },
    apply: true,
    ...inputOverrides,
  };
};

const migrateFixture = async ({ bytes, key, contentType }) => {
  const s3 = makeS3();
  const input = migrationInput({
    sourceBytes: bytes,
    s3,
    object: { key, size: bytes.length, contentType },
  });
  const result = await migrateObject(input);
  return {
    input,
    result,
    s3,
    stored: s3.objects.get(`legacy/maps/${key}`),
  };
};

test('resolves absolute Supabase URLs and relative storage paths to bucket object keys', () => {
  assert.deepEqual(
    getStorageReference(
      `${EXPECTED_SUPABASE_URL}/storage/v1/object/public/maps/mirage%20night.png`,
      'maps',
      EXPECTED_SUPABASE_URL,
    ),
    { bucket: 'maps', key: 'mirage night.png' },
  );
  assert.deepEqual(
    getStorageReference(
      `${EXPECTED_SUPABASE_URL}/storage/v1/object/public/utility-points/line-images/zoom%20in.png`,
      'utility-points',
      EXPECTED_SUPABASE_URL,
    ),
    { bucket: 'utility-points', key: 'line-images/zoom in.png' },
  );
  assert.deepEqual(
    getStorageReference('maps/mirage.png', 'maps', EXPECTED_SUPABASE_URL),
    { bucket: 'maps', key: 'mirage.png' },
  );
  assert.deepEqual(
    getStorageReference('utility-points/line-images/zoom.png', 'maps', EXPECTED_SUPABASE_URL),
    { bucket: 'utility-points', key: 'line-images/zoom.png' },
  );
  assert.deepEqual(
    getStorageReference('line-images/zoom.png', 'utility-points', EXPECTED_SUPABASE_URL),
    { bucket: 'utility-points', key: 'line-images/zoom.png' },
  );
  assert.deepEqual(
    getStorageReference('42/1760000000000-lineup.png', 'utility-points', EXPECTED_SUPABASE_URL),
    { bucket: 'utility-points', key: '42/1760000000000-lineup.png' },
  );
});

test('ignores absolute R2 URLs and local app asset paths during Supabase inventory', () => {
  for (const localPath of [
    '/images/maps/mirage.png',
    'images/maps/mirage.png',
    '/uploads/profile/avatar.png',
    'uploads/profile/avatar.png',
  ]) {
    assert.equal(
      getStorageReference(localPath, 'maps', EXPECTED_SUPABASE_URL),
      null,
      `${localPath} should not be treated as a Supabase object`,
    );
  }
  assert.equal(
    getStorageReference(
      'https://images.nexa-strike.com/maps/mirage.png',
      'maps',
      EXPECTED_SUPABASE_URL,
    ),
    null,
  );
  assert.equal(
    getStorageReference(
      'https://external.example/maps/mirage.png',
      'maps',
      EXPECTED_SUPABASE_URL,
    ),
    null,
  );
  assert.equal(
    getStorageReference(
      'https://other-project.supabase.co/storage/v1/object/public/maps/mirage.png',
      'maps',
      EXPECTED_SUPABASE_URL,
    ),
    null,
  );
  const originErrors = [];
  assert.equal(
    getStorageReference(
      'http://zcgsecvulnijmimjvetk.supabase.co/storage/v1/object/public/maps/mirage.png',
      'maps',
      EXPECTED_SUPABASE_URL,
      (reason) => originErrors.push(reason),
    ),
    null,
  );
  assert.deepEqual(originErrors, ['unexpected-supabase-origin']);
});

test('requires the configured Supabase URL to identify the expected project', async () => {
  assert.equal(resolveSupabaseUrl(EXPECTED_SUPABASE_URL), EXPECTED_SUPABASE_URL);
  assert.equal(resolveSupabaseUrl(`${EXPECTED_SUPABASE_URL}/`), EXPECTED_SUPABASE_URL);
  assert.throws(
    () => resolveSupabaseUrl('https://other-project.supabase.co'),
    /expected project zcgsecvulnijmimjvetk/,
  );
  assert.throws(
    () => resolveSupabaseUrl('not a URL'),
    /expected project zcgsecvulnijmimjvetk/,
  );
  assert.throws(
    () => resolveSupabaseUrl(''),
    /expected project zcgsecvulnijmimjvetk/,
  );

  let supabaseClientCreations = 0;
  for (const env of [
    { SUPABASE_URL: 'https://other-project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-only' },
    { VITE_SUPABASE_URL: 'https://other-project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-only' },
    { SUPABASE_SERVICE_ROLE_KEY: 'test-only' },
  ]) {
    await assert.rejects(
      run({
        args: [],
        env,
        createSupabase: () => {
          supabaseClientCreations += 1;
          throw new Error('Supabase access should not be reached');
        },
      }),
      /expected project zcgsecvulnijmimjvetk/,
    );
  }
  assert.equal(supabaseClientCreations, 0);
});

test('reports malformed relative and absolute references without exposing their values', async () => {
  const invalidAbsolute = `${EXPECTED_SUPABASE_URL}/storage/v1/object/public/maps/bad%ZZ.png`;
  const invalidAbsoluteUrl = 'https://%';
  const invalidReasons = [];
  assert.equal(
    getStorageReference(invalidAbsoluteUrl, 'maps', EXPECTED_SUPABASE_URL, (reason) => {
      invalidReasons.push(reason);
    }),
    null,
  );
  assert.deepEqual(invalidReasons, ['malformed-absolute-url']);

  const supabase = {
    from(table) {
      return {
        select() {
          return {
            range: async () => ({
              data: table === 'utility_points'
                ? [
                  { id: 8, image_url: 'line-images/bad%ZZ.png' },
                  { id: 9, image_url: invalidAbsolute },
                ]
                : [],
              error: null,
            }),
          };
        },
      };
    },
  };
  const { references, invalidReferences } = await getReferences(supabase, EXPECTED_SUPABASE_URL);

  assert.equal(references.size, 0);
  assert.deepEqual(invalidReferences, [
    { table: 'utility_points', column: 'image_url', id: 8, reason: 'invalid-percent-encoding' },
    { table: 'utility_points', column: 'image_url', id: 9, reason: 'invalid-percent-encoding' },
  ]);
  assert.equal(JSON.stringify(invalidReferences).includes('bad%ZZ'), false);
});

test('keeps clip media references in the clips Supabase bucket', () => {
  assert.deepEqual(
    getStorageReference(
      `${EXPECTED_SUPABASE_URL}/storage/v1/object/public/clips/1760000000000-tournament.mp4`,
      'clips',
      EXPECTED_SUPABASE_URL,
    ),
    { bucket: 'clips', key: '1760000000000-tournament.mp4' },
  );
});

test('copies and verifies the image before updating references', async () => {
  const input = migrationInput();
  const result = await migrateObject(input);
  const stored = input.s3.objects.get('legacy/maps/mirage.png');
  const expected = await sanitizeImage(PNG, 'image/png');
  assert.equal(result.status, 'copied');
  assert.equal(result.updatedReferences, 1);
  assert.equal(input.s3.puts, 1);
  assert.deepEqual(stored.bytes, expected.bytes);
  assert.equal(stored.contentType, 'image/png');
  assert.equal(stored.contentLength, stored.bytes.length);
  assert.equal(stored.metadata.sha256, createHash('sha256').update(stored.bytes).digest('hex'));
  assert.equal(stored.metadata.sanitizerversion, IMAGE_SANITIZER_VERSION);
});

test('sanitizes JPEG EXIF/GPS and applies orientation before upload', async () => {
  const source = await createExifGpsJpeg();
  const sourceMetadata = await sharp(source).metadata();
  assert.equal(sourceMetadata.orientation, 6);
  assert.ok(sourceMetadata.exif.includes(Buffer.from('GPS-SENTINEL')));

  const { result, s3, stored } = await migrateFixture({
    bytes: source,
    key: 'mirage.jpg',
    contentType: 'image/jpeg',
  });
  const finalMetadata = await sharp(stored.bytes).metadata();

  assert.equal(result.status, 'copied');
  assert.notDeepEqual(stored.bytes, source);
  assert.equal(finalMetadata.width, 3);
  assert.equal(finalMetadata.height, 2);
  assert.equal(finalMetadata.orientation, undefined);
  assert.equal(finalMetadata.exif, undefined);
  assert.equal(finalMetadata.icc, undefined);
  assert.equal(s3.puts, 1);
});

for (const [format, extension, contentType] of [
  ['png', 'png', 'image/png'],
  ['webp', 'webp', 'image/webp'],
]) {
  test(`uploads only the sanitized static ${format.toUpperCase()} buffer`, async () => {
    const source = await createStaticImage(format);
    const expected = await sanitizeImage(source, contentType);
    const { result, stored } = await migrateFixture({
      bytes: source,
      key: `mirage.${extension}`,
      contentType,
    });

    assert.equal(result.status, 'copied');
    assert.deepEqual(stored.bytes, expected.bytes);
    assert.equal(getStoredImageType(stored.bytes), contentType);
    assert.equal(stored.contentType, contentType);
    assert.equal(stored.contentLength, expected.bytes.length);
    assert.equal(stored.metadata.sha256, createHash('sha256').update(expected.bytes).digest('hex'));
    assert.equal(stored.metadata.sanitizerversion, IMAGE_SANITIZER_VERSION);
  });
}

for (const format of ['gif', 'webp']) {
  test(`preserves animated ${format.toUpperCase()} frames, delays, loop, and dimensions`, async () => {
    const source = await createAnimatedImage(format);
    const contentType = `image/${format}`;
    const expected = await sanitizeImage(source, contentType);
    const { result, stored } = await migrateFixture({
      bytes: source,
      key: `mirage.${format}`,
      contentType,
    });
    const metadata = await sharp(stored.bytes, { animated: true }).metadata();

    assert.equal(result.status, 'copied');
    assert.deepEqual(stored.bytes, expected.bytes);
    assert.equal(metadata.pages, 2);
    assert.equal(metadata.width, 2);
    assert.equal(metadata.pageHeight, 2);
    assert.deepEqual(metadata.delay, [100, 200]);
    assert.equal(metadata.loop, 3);
  });
}

test('retries failed source downloads and avoids duplicate destination uploads', async () => {
  const s3 = makeS3();
  const failed = migrationInput({
    s3,
    supabase: makeSupabase({ downloadError: { statusCode: 503 } }),
  });
  await assert.rejects(migrateObject(failed), /Supabase download failed/);

  const retry = migrationInput({ s3 });
  assert.equal((await migrateObject(retry)).status, 'copied');
  assert.equal((await migrateObject(retry)).status, 'already-copied');
  assert.equal(s3.puts, 1);
});

test('prevents a conflicting migration from overwriting an existing R2 object', async () => {
  const s3 = makeS3();
  const key = 'legacy/maps/mirage.png';
  const original = Buffer.from('existing object');
  s3.objects.set(key, {
    bytes: original,
    metadata: { sha256: 'different-source' },
    contentType: 'image/png',
  });

  await assert.rejects(migrateObject(migrationInput({ s3 })), /Existing R2 object differs/);
  assert.deepEqual(s3.objects.get(key).bytes, original);
  assert.equal(s3.puts, 0);
});

test('does not treat an unmarked legacy object as already sanitized', async () => {
  const expected = await sanitizeImage(PNG, 'image/png');
  const s3 = makeS3();
  const key = 'legacy/maps/mirage.png';
  const original = Buffer.from(expected.bytes);
  s3.objects.set(key, {
    bytes: original,
    metadata: { sha256: createHash('sha256').update(original).digest('hex') },
    contentType: 'image/png',
  });

  await assert.rejects(migrateObject(migrationInput({ s3 })), /Existing R2 object differs/);
  assert.deepEqual(s3.objects.get(key).bytes, original);
  assert.equal(s3.puts, 0);
});

test('concurrent migration runs use one conditional write and verify the winning object', async () => {
  const s3 = makeS3();
  const input = migrationInput({ s3 });
  const expected = await sanitizeImage(PNG, 'image/png');
  const results = await Promise.all([
    migrateObject(input),
    migrateObject(input),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['already-copied', 'copied']);
  assert.equal(s3.puts, 1);
  assert.deepEqual(s3.objects.get('legacy/maps/mirage.png').bytes, expected.bytes);
});

test('rejects unsupported image formats without publishing', async () => {
  const s3 = makeS3();
  const result = await migrateObject(migrationInput({
    s3,
    object: { key: 'mirage.svg', size: 12, contentType: 'image/svg+xml' },
  }));
  assert.equal(result.status, 'unsupported');
  assert.equal(s3.puts, 0);
});

test('rejects sanitization failures without publishing', async () => {
  const source = create16BitPng();
  const supabase = makeSupabase({ bytes: source });
  const s3 = makeS3();
  const result = await migrateObject(migrationInput({
    supabase,
    s3,
    sourceBytes: source,
    object: { key: 'mirage.png', size: source.length, contentType: 'image/png' },
  }));
  assert.equal(result.status, 'unsupported');
  assert.match(result.reason, /more than 8 bits per channel/);
  assert.equal(s3.puts, 0);
});

test('rejects animations beyond the sanitizer frame limit without publishing', async () => {
  const source = await createTooManyFramesWebp();
  const s3 = makeS3();
  const result = await migrateObject(migrationInput({
    sourceBytes: source,
    s3,
    object: { key: 'mirage.webp', size: source.length, contentType: 'image/webp' },
  }));
  assert.equal(result.status, 'unsupported');
  assert.equal(s3.puts, 0);
});

test('does not delete objects when publication fails', async () => {
  const s3 = makeS3({ putError: new Error('simulated publication failure') });
  const input = migrationInput({ s3 });

  await assert.rejects(migrateObject(input), /simulated publication failure/);
  assert.equal(s3.calls.some((command) => command.constructor.name === 'DeleteObjectCommand'), false);
  assert.equal(input.supabase.updates, 0);
});

test('inventory mode plans source bytes without publishing or updating references', async () => {
  const s3 = makeS3();
  const input = migrationInput({
    s3,
    supabase: makeSupabase({ bytes: PNG }),
    apply: false,
  });

  const result = await migrateObject(input);

  assert.equal(result.status, 'planned');
  assert.equal(result.sha256, createHash('sha256').update(PNG).digest('hex'));
  assert.equal(s3.calls.length, 0);
  assert.equal(input.supabase.updates, 0);
});

test('rejects invalid image bytes before writing to R2', async () => {
  const s3 = makeS3();
  const supabase = makeSupabase();
  supabase.storage.from = () => ({
    download: async () => ({ data: new Blob(['not an image']), error: null }),
  });
  const result = await migrateObject(migrationInput({ supabase, s3 }));
  assert.equal(result.status, 'unsupported');
  assert.equal(s3.puts, 0);
});

test('skips oversized source objects before downloading their contents', async () => {
  let downloadCalls = 0;
  const supabase = makeSupabase();
  supabase.storage.from = () => ({
    download: async () => {
      downloadCalls += 1;
      return { data: new Blob([PNG]), error: null };
    },
  });
  const s3 = makeS3();
  const result = await migrateObject(migrationInput({
    supabase,
    s3,
    object: {
      key: 'mirage.png',
      size: 50 * 1024 * 1024 + 1,
      contentType: 'image/png',
    },
  }));
  assert.equal(result.status, 'unsupported');
  assert.equal(downloadCalls, 0);
  assert.equal(s3.puts, 0);
});

test('recognizes image signatures for migration verification', () => {
  assert.equal(getStoredImageType(PNG, 'image/png'), 'image/png');
  assert.equal(getStoredImageType(PNG, 'image/jpeg'), null);
  assert.equal(isSafeStorageKey('maps/season/file.png'), true);
  assert.equal(isSafeStorageKey('maps/../private.png'), false);
});

test('rejects truncated images that only contain a valid PNG signature', async () => {
  const supabase = makeSupabase();
  const truncated = Buffer.concat([PNG.subarray(0, 8), Buffer.from('truncated')]);
  supabase.storage.from = () => ({
    download: async () => ({ data: new Blob([truncated]), error: null }),
  });
  const s3 = makeS3();
  const result = await migrateObject(migrationInput({ supabase, s3 }));
  assert.equal(result.status, 'unsupported');
  assert.equal(s3.puts, 0);
});
