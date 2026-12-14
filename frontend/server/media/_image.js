const sharp = require('sharp');
const { MAX_IMAGE_SIZE, getImageType } = require('./_r2');

const FORMAT_TYPES = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_IMAGE_FRAMES = 1000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const GIF_LOOP_EXTENSIONS = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0']);

class ImageSanitizationError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'ImageSanitizationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const getPngChunks = (bytes) => {
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  const chunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > bytes.length) throw new Error('Invalid PNG chunk length');

    const type = bytes.toString('ascii', offset + 4, offset + 8);
    chunks.push({ type, start: offset, end });
    offset = end;
    if (type === 'IEND') return chunks;
  }
  throw new Error('PNG is missing its end chunk');
};

const hasAnimatedPngControlChunk = (bytes) => getPngChunks(bytes)
  .some(({ type }) => type === 'acTL');

const stripPngMetadata = (bytes) => {
  const chunks = getPngChunks(bytes);
  if (chunks.some(({ type }) => type === 'acTL')) {
    throw new ImageSanitizationError(
      'UNSUPPORTED_ANIMATION',
      'Animated PNG images are not supported',
      415,
    );
  }

  const retained = [bytes.subarray(0, 8)];
  for (const { type, start, end } of chunks) {
    const isCritical = type[0] === type[0].toUpperCase();
    if (isCritical || type === 'tRNS') retained.push(bytes.subarray(start, end));
  }
  return Buffer.concat(retained);
};

const readGifSubBlocks = (bytes, start) => {
  const blocks = [];
  let offset = start;
  while (offset < bytes.length) {
    const size = bytes[offset];
    offset += 1;
    if (size === 0) return { data: Buffer.concat(blocks), offset };
    if (offset + size > bytes.length) throw new Error('Invalid GIF sub-block');
    blocks.push(bytes.subarray(offset, offset + size));
    offset += size;
  }
  throw new Error('GIF sub-block is unterminated');
};

const getGifLoopCount = (bytes) => {
  if (
    !Buffer.isBuffer(bytes)
    || bytes.length < 13
    || !['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
  ) {
    throw new Error('Invalid GIF header');
  }

  const packed = bytes[10];
  let offset = 13;
  if (packed & 0x80) offset += 3 * (2 ** ((packed & 0x07) + 1));

  while (offset < bytes.length) {
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0x3b) return null;

    if (marker === 0x21) {
      if (offset >= bytes.length) throw new Error('Invalid GIF extension');
      const label = bytes[offset];
      offset += 1;
      if (label === 0xff) {
        if (offset >= bytes.length) throw new Error('Invalid GIF application extension');
        const size = bytes[offset];
        offset += 1;
        if (offset + size > bytes.length) throw new Error('Invalid GIF application identifier');
        const application = bytes.subarray(offset, offset + size).toString('ascii');
        offset += size;
        const { data, offset: nextOffset } = readGifSubBlocks(bytes, offset);
        offset = nextOffset;
        if (GIF_LOOP_EXTENSIONS.has(application) && data.length >= 3 && data[0] === 1) {
          const repetitions = data.readUInt16LE(1);
          // Netscape stores repeats after the first play; Sharp reports total plays.
          return repetitions === 0 ? 0 : repetitions + 1;
        }
      } else {
        const { offset: nextOffset } = readGifSubBlocks(bytes, offset);
        offset = nextOffset;
      }
      continue;
    }

    if (marker === 0x2c) {
      if (offset + 9 > bytes.length) throw new Error('Invalid GIF image descriptor');
      const imagePacked = bytes[offset + 8];
      offset += 9;
      if (imagePacked & 0x80) offset += 3 * (2 ** ((imagePacked & 0x07) + 1));
      if (offset >= bytes.length) throw new Error('Invalid GIF image data');
      offset += 1;
      const { offset: nextOffset } = readGifSubBlocks(bytes, offset);
      offset = nextOffset;
      continue;
    }

    throw new Error('Invalid GIF block');
  }
  throw new Error('GIF is missing its trailer');
};

const getImageMetadata = (bytes) => sharp(bytes, {
  failOn: 'warning',
  limitInputPixels: MAX_IMAGE_PIXELS,
  animated: true,
}).metadata();

const getPageCount = (metadata) => (
  metadata.pages === undefined ? 1 : metadata.pages
);
const getPageHeight = (metadata) => (
  metadata.pageHeight === undefined ? metadata.height : metadata.pageHeight
);

const hasValidDimensions = (metadata) => {
  const pages = getPageCount(metadata);
  const pageHeight = getPageHeight(metadata);
  return Boolean(FORMAT_TYPES[metadata.format])
    && Number.isSafeInteger(metadata.width)
    && Number.isSafeInteger(pageHeight)
    && Number.isSafeInteger(pages)
    && metadata.width >= 1
    && pageHeight >= 1
    && pages >= 1
    && pages <= MAX_IMAGE_FRAMES
    && metadata.width * pageHeight * pages <= MAX_IMAGE_PIXELS;
};

const isValidImage = async (bytes, expectedType) => {
  if (
    !Buffer.isBuffer(bytes)
    || bytes.length < 1
    || bytes.length > MAX_IMAGE_SIZE
    || getImageType(bytes.subarray(0, 32)) !== expectedType
  ) {
    return false;
  }

  try {
    if (expectedType === 'image/png' && hasAnimatedPngControlChunk(bytes)) return false;
    const metadata = await getImageMetadata(bytes);
    if (FORMAT_TYPES[metadata.format] !== expectedType || !hasValidDimensions(metadata)) return false;

    await sharp(bytes, {
      failOn: 'warning',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: true,
    }).resize(1, 1, { fit: 'inside' }).toBuffer();
    return true;
  } catch {
    return false;
  }
};

const sanitizeImage = async (bytes, expectedType) => {
  if (
    Buffer.isBuffer(bytes)
    && expectedType === 'image/png'
    && getImageType(bytes.subarray(0, 32)) === expectedType
  ) {
    try {
      if (hasAnimatedPngControlChunk(bytes)) {
        throw new ImageSanitizationError(
          'UNSUPPORTED_ANIMATION',
          'Animated PNG images are not supported',
          415,
        );
      }
    } catch (error) {
      if (error instanceof ImageSanitizationError) throw error;
    }
  }

  if (!await isValidImage(bytes, expectedType)) {
    throw new ImageSanitizationError('INVALID_IMAGE', 'Uploaded file is not a supported image');
  }

  let metadata;
  try {
    metadata = await getImageMetadata(bytes);
  } catch {
    throw new ImageSanitizationError('INVALID_IMAGE', 'Uploaded file is not a supported image');
  }

  if (metadata.depth !== 'uchar') {
    throw new ImageSanitizationError(
      'UNSUPPORTED_BIT_DEPTH',
      'Images with more than 8 bits per channel are not supported',
      415,
    );
  }

  const pages = getPageCount(metadata);
  const animated = pages > 1;
  if (animated && !['gif', 'webp'].includes(metadata.format)) {
    throw new ImageSanitizationError(
      'UNSUPPORTED_ANIMATION',
      'This animated image format is not supported',
      415,
    );
  }

  let loop;
  if (animated) {
    if (
      !Array.isArray(metadata.delay)
      || metadata.delay.length !== pages
      || !metadata.delay.every((delay) => Number.isSafeInteger(delay) && delay >= 0)
    ) {
      throw new ImageSanitizationError(
        'UNSUPPORTED_ANIMATION',
        'Animation timing could not be preserved',
        415,
      );
    }

    if (metadata.format === 'gif') {
      try {
        loop = getGifLoopCount(bytes);
      } catch {
        throw new ImageSanitizationError(
          'UNSUPPORTED_ANIMATION',
          'GIF loop settings could not be preserved',
          415,
        );
      }
      if (loop === null || loop !== metadata.loop) {
        throw new ImageSanitizationError(
          'UNSUPPORTED_ANIMATION',
          'GIF loop settings could not be preserved',
          415,
        );
      }
    } else {
      loop = metadata.loop;
      if (!Number.isSafeInteger(loop) || loop < 0) {
        throw new ImageSanitizationError(
          'UNSUPPORTED_ANIMATION',
          'Animation loop settings could not be preserved',
          415,
        );
      }
    }
  }

  let output;
  try {
    let pipeline = sharp(bytes, {
      failOn: 'warning',
      limitInputPixels: MAX_IMAGE_PIXELS,
      animated: true,
    }).rotate().toColourspace('srgb');

    const animationOptions = animated ? { delay: metadata.delay, loop } : {};
    if (metadata.format === 'jpeg') {
      pipeline = pipeline.jpeg({ quality: 100, chromaSubsampling: '4:4:4' });
    } else if (metadata.format === 'png') {
      pipeline = pipeline.png();
    } else if (metadata.format === 'gif') {
      pipeline = pipeline.gif({ ...animationOptions, keepDuplicateFrames: true, colours: 256 });
    } else if (metadata.format === 'webp') {
      pipeline = pipeline.webp({ ...animationOptions, lossless: true });
    } else {
      throw new ImageSanitizationError('UNSUPPORTED_FORMAT', 'This image format is not supported', 415);
    }

    output = await pipeline.toBuffer();
    if (metadata.format === 'png') output = stripPngMetadata(output);
  } catch (error) {
    if (error instanceof ImageSanitizationError) throw error;
    throw new ImageSanitizationError(
      'IMAGE_REENCODE_FAILED',
      'The image could not be safely re-encoded',
      422,
    );
  }

  if (output.length < 1 || output.length > MAX_IMAGE_SIZE) {
    throw new ImageSanitizationError(
      'OUTPUT_TOO_LARGE',
      'The cleaned image exceeds the maximum allowed size',
      413,
    );
  }

  let outputMetadata;
  try {
    outputMetadata = await getImageMetadata(output);
  } catch {
    throw new ImageSanitizationError(
      'IMAGE_REENCODE_FAILED',
      'The cleaned image could not be verified',
      422,
    );
  }

  const swapsOrientation = [5, 6, 7, 8].includes(metadata.orientation);
  const expectedWidth = swapsOrientation ? getPageHeight(metadata) : metadata.width;
  const expectedPageHeight = swapsOrientation ? metadata.width : getPageHeight(metadata);
  const outputPages = getPageCount(outputMetadata);
  if (
    FORMAT_TYPES[outputMetadata.format] !== expectedType
    || !hasValidDimensions(outputMetadata)
    || outputMetadata.width !== expectedWidth
    || getPageHeight(outputMetadata) !== expectedPageHeight
    || outputPages !== pages
    || outputMetadata.orientation
    || outputMetadata.exif
    || outputMetadata.icc
    || outputMetadata.iptc
    || outputMetadata.xmp
    || outputMetadata.tifftagPhotoshop
    || outputMetadata.comments?.length
    || (animated && (
      outputMetadata.loop !== loop
      || outputMetadata.delay?.length !== metadata.delay.length
      || outputMetadata.delay.some((delay, index) => delay !== metadata.delay[index])
    ))
  ) {
    throw new ImageSanitizationError(
      'IMAGE_REENCODE_FAILED',
      'The cleaned image did not preserve its supported image properties',
      422,
    );
  }

  if (!await isValidImage(output, expectedType)) {
    throw new ImageSanitizationError(
      'IMAGE_REENCODE_FAILED',
      'The cleaned image could not be verified',
      422,
    );
  }

  return {
    bytes: output,
    contentType: expectedType,
    size: output.length,
  };
};

module.exports = {
  ImageSanitizationError,
  isValidImage,
  sanitizeImage,
  MAX_IMAGE_FRAMES,
  MAX_IMAGE_PIXELS,
};
