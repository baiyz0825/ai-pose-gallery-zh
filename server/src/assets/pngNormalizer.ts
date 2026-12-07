import { deflateSync, inflateSync } from 'node:zlib';

const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 33_554_432;
const MAX_PNG_IDAT_BYTES = 64 * 1024 * 1024;
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export type DecodedRgbaPng = {
  width: number;
  height: number;
  rgba: Uint8Array;
};

export function decodeRgbaPng(bytes: Uint8Array): DecodedRgbaPng | undefined {
  try {
    if (bytes.byteLength < 33) return undefined;
    for (let i = 0; i < 8; i += 1) {
      if (bytes[i] !== PNG_SIGNATURE[i]) return undefined;
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks: Uint8Array[] = [];

    while (offset + 12 <= bytes.byteLength) {
      const length =
        ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
      const type = String.fromCharCode(
        bytes[offset + 4]!,
        bytes[offset + 5]!,
        bytes[offset + 6]!,
        bytes[offset + 7]!,
      );
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > bytes.byteLength) break;
      const chunkData = bytes.subarray(dataStart, dataEnd);

      if (type === 'IHDR' && chunkData.byteLength >= 13) {
        width = ((chunkData[0]! << 24) | (chunkData[1]! << 16) | (chunkData[2]! << 8) | chunkData[3]!) >>> 0;
        height = ((chunkData[4]! << 24) | (chunkData[5]! << 16) | (chunkData[6]! << 8) | chunkData[7]!) >>> 0;
        bitDepth = chunkData[8]!;
        colorType = chunkData[9]!;
        interlace = chunkData[12]!;
      } else if (type === 'IDAT') {
        idatChunks.push(chunkData);
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }

    if (width === 0 || height === 0 || bitDepth !== 8 || colorType !== 6 || interlace !== 0 || idatChunks.length === 0) {
      return undefined;
    }
    if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) {
      return undefined;
    }

    const totalIdatLen = idatChunks.reduce((acc, c) => acc + c.byteLength, 0);
    if (totalIdatLen === 0 || totalIdatLen > MAX_PNG_IDAT_BYTES) {
      return undefined;
    }

    const idatCombined = new Uint8Array(totalIdatLen);
    let pos = 0;
    for (const chunk of idatChunks) {
      idatCombined.set(chunk, pos);
      pos += chunk.byteLength;
    }

    const bpp = 4;
    const stride = width * bpp;
    const expectedRawBytes = (stride + 1) * height;
    const raw = inflateSync(idatCombined, { maxOutputLength: expectedRawBytes });
    if (raw.byteLength < expectedRawBytes) return undefined;

    const rgba = new Uint8Array(stride * height);
    for (let y = 0; y < height; y += 1) {
      const filterType = raw[y * (stride + 1)]!;
      const rowInStart = y * (stride + 1) + 1;
      const rowOutStart = y * stride;
      const prevOutStart = (y - 1) * stride;

      for (let x = 0; x < stride; x += 1) {
        const val = raw[rowInStart + x]!;
        const left = x >= bpp ? rgba[rowOutStart + x - bpp]! : 0;
        const up = y > 0 ? rgba[prevOutStart + x]! : 0;
        const upLeft = y > 0 && x >= bpp ? rgba[prevOutStart + x - bpp]! : 0;
        let out = val;
        if (filterType === 1) out = (val + left) & 0xff;
        else if (filterType === 2) out = (val + up) & 0xff;
        else if (filterType === 3) out = (val + ((left + up) >> 1)) & 0xff;
        else if (filterType === 4) out = (val + paethPredictor(left, up, upLeft)) & 0xff;
        rgba[rowOutStart + x] = out;
      }
    }

    return { width, height, rgba };
  } catch {
    return undefined;
  }
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.byteLength);
  const len = data.byteLength;
  chunk[0] = (len >>> 24) & 0xff;
  chunk[1] = (len >>> 16) & 0xff;
  chunk[2] = (len >>> 8) & 0xff;
  chunk[3] = len & 0xff;
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.byteLength));
  const crcPos = 8 + data.byteLength;
  chunk[crcPos] = (crc >>> 24) & 0xff;
  chunk[crcPos + 1] = (crc >>> 16) & 0xff;
  chunk[crcPos + 2] = (crc >>> 8) & 0xff;
  chunk[crcPos + 3] = crc & 0xff;
  return chunk;
}

export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  ihdr[0] = (width >>> 24) & 0xff;
  ihdr[1] = (width >>> 16) & 0xff;
  ihdr[2] = (width >>> 8) & 0xff;
  ihdr[3] = width & 0xff;
  ihdr[4] = (height >>> 24) & 0xff;
  ihdr[5] = (height >>> 16) & 0xff;
  ihdr[6] = (height >>> 8) & 0xff;
  ihdr[7] = height & 0xff;
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const outRow = y * (stride + 1);
    raw[outRow] = 1; // Sub filter for compact IDAT
    const inRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? rgba[inRow + x - 4]! : 0;
      raw[outRow + 1 + x] = (rgba[inRow + x]! - left) & 0xff;
    }
  }

  const compressed = deflateSync(raw, { level: 6 });
  const ihdrChunk = makeChunk('IHDR', ihdr);
  const idatChunk = makeChunk('IDAT', compressed);
  const iendChunk = makeChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(PNG_SIGNATURE.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength);
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.byteLength;
  out.set(ihdrChunk, pos);
  pos += ihdrChunk.byteLength;
  out.set(idatChunk, pos);
  pos += idatChunk.byteLength;
  out.set(iendChunk, pos);
  return out;
}

export type NormalizeCutoutOptions = {
  alphaThreshold?: number;
  paddingRatio?: number;
};

/**
 * Tight-crops transparent borders around the foreground alpha bounding box and
 * re-centers the garment inside an evenly padded RGBA canvas.
 */
export function normalizeCutoutPng(bytes: Uint8Array, options: NormalizeCutoutOptions = {}): Uint8Array {
  const decoded = decodeRgbaPng(bytes);
  if (!decoded) return bytes;

  const { width, height, rgba } = decoded;
  const alphaThreshold = options.alphaThreshold ?? 16;
  const paddingRatio = Math.max(0, Math.min(0.4, options.paddingRatio ?? 0.08));

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const a = rgba[rowOffset + x * 4 + 3]!;
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return bytes;
  }

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const pad = Math.max(4, Math.round(Math.max(cropW, cropH) * paddingRatio));
  const outW = cropW + pad * 2;
  const outH = cropH + pad * 2;

  // Skip re-encoding if already tightly cropped and centered within ~2px tolerance
  const curLeft = minX;
  const curRight = width - 1 - maxX;
  const curTop = minY;
  const curBottom = height - 1 - maxY;
  if (
    Math.abs(curLeft - pad) <= 2 &&
    Math.abs(curRight - pad) <= 2 &&
    Math.abs(curTop - pad) <= 2 &&
    Math.abs(curBottom - pad) <= 2
  ) {
    return bytes;
  }

  if (outW > MAX_PNG_DIMENSION || outH > MAX_PNG_DIMENSION || outW * outH > MAX_PNG_PIXELS) {
    return bytes;
  }

  const outRgba = new Uint8Array(outW * outH * 4);
  for (let y = 0; y < cropH; y += 1) {
    const srcStart = ((minY + y) * width + minX) * 4;
    const srcEnd = srcStart + cropW * 4;
    const dstStart = ((pad + y) * outW + pad) * 4;
    outRgba.set(rgba.subarray(srcStart, srcEnd), dstStart);
  }

  return encodeRgbaPng(outW, outH, outRgba);
}
