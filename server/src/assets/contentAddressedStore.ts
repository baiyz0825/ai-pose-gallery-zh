import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
const STORAGE_PREFIX = path.posix.join('objects', 'sha256');

export type ContentAddressedStoreErrorCode =
  | 'EMPTY_INPUT'
  | 'MAX_SIZE_EXCEEDED'
  | 'UNSUPPORTED_FORMAT'
  | 'MIME_MISMATCH'
  | 'INVALID_STORAGE_KEY'
  | 'PATH_ESCAPE'
  | 'NOT_FOUND'
  | 'STORAGE_IO_ERROR';

export class ContentAddressedStoreError extends Error {
  readonly code: ContentAddressedStoreErrorCode;

  constructor(code: ContentAddressedStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ContentAddressedStoreError';
    this.code = code;
  }
}

export type ContentAddressedStoreResult = {
  storageKey: string;
  sha256: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  extension: 'png' | 'jpg' | 'webp';
  byteSize: number;
  width: number;
  height: number;
  created: boolean;
  deduplicated: boolean;
};

type DetectedImage = Pick<ContentAddressedStoreResult, 'mime' | 'extension' | 'width' | 'height'>;

type StoreFileSystem = {
  mkdir: typeof fs.promises.mkdir;
  open: typeof fs.promises.open;
  rename: typeof fs.promises.rename;
  unlink: typeof fs.promises.unlink;
  lstat: typeof fs.promises.lstat;
  realpath: typeof fs.promises.realpath;
};

export type ContentAddressedStoreOptions = {
  maxBytes?: number;
  fs?: Partial<StoreFileSystem>;
};

export class ContentAddressedStore {
  private readonly root: string;
  private readonly maxBytes: number;
  private readonly fileSystem: StoreFileSystem;

  constructor(root: string, options: ContentAddressedStoreOptions = {}) {
    this.root = path.resolve(root);
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes <= 0) {
      throw new RangeError('maxBytes must be a positive safe integer');
    }
    this.fileSystem = {
      mkdir: fs.promises.mkdir,
      open: fs.promises.open,
      rename: fs.promises.rename,
      unlink: fs.promises.unlink,
      lstat: fs.promises.lstat,
      realpath: fs.promises.realpath,
      ...options.fs,
    };
  }

  async put(input: Uint8Array, originalName: string, declaredMime?: string): Promise<ContentAddressedStoreResult> {
    const bytes = Buffer.from(input);
    if (bytes.byteLength === 0) {
      throw new ContentAddressedStoreError('EMPTY_INPUT', 'Input is empty');
    }
    if (bytes.byteLength > this.maxBytes) {
      throw new ContentAddressedStoreError('MAX_SIZE_EXCEEDED', 'Input exceeds maximum allowed size');
    }

    const detected = detectImage(bytes);
    if (!detected) {
      throw new ContentAddressedStoreError('UNSUPPORTED_FORMAT', 'Unsupported image format');
    }
    const originalExtension = inferExtension(originalName);
    if (originalExtension && originalExtension !== detected.extension) {
      throw new ContentAddressedStoreError('UNSUPPORTED_FORMAT', 'Original extension does not match detected image type');
    }
    if (declaredMime !== undefined && declaredMime.trim().toLowerCase() !== detected.mime) {
      throw new ContentAddressedStoreError('MIME_MISMATCH', 'Declared MIME does not match detected image type');
    }

    const hash = createHash('sha256').update(bytes).digest('hex');
    const storageKey = `${STORAGE_PREFIX}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.${detected.extension}`;
    const root = await this.ensureRoot();
    const target = path.join(root, ...storageKey.split('/'));
    const targetDirectory = path.dirname(target);
    await this.ensureDirectoryWithinRoot(root, targetDirectory);

    const existing = await this.existingObject(root, storageKey, target);
    if (existing) {
      return this.result(storageKey, hash, bytes.byteLength, detected, false, true);
    }

    const temporary = path.join(targetDirectory, `.${hash}.${randomUUID()}.tmp`);
    let handle: fs.promises.FileHandle | undefined;
    try {
      handle = await this.fileSystem.open(temporary, 'wx', 0o600);
      await handle.write(bytes, 0, bytes.byteLength, 0);
      await handle.sync();
      await handle.close();
      handle = undefined;

      const raced = await this.existingObject(root, storageKey, target);
      if (raced) {
        return this.result(storageKey, hash, bytes.byteLength, detected, false, true);
      }
      await this.fileSystem.rename(temporary, target);
      return this.result(storageKey, hash, bytes.byteLength, detected, true, false);
    } catch (error) {
      throw new ContentAddressedStoreError(
        'STORAGE_IO_ERROR',
        `Storage operation failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await this.fileSystem.unlink(temporary).catch(() => undefined);
    }
  }

  async read(storageKey: string): Promise<Uint8Array> {
    const resolved = await this.resolve(storageKey);
    try {
      return await readFile(resolved);
    } catch (error) {
      throw new ContentAddressedStoreError('NOT_FOUND', 'Storage object does not exist', { cause: error });
    }
  }

  async resolve(storageKey: string): Promise<string> {
    validateStorageKey(storageKey);
    const root = await this.ensureRoot();
    const candidate = path.resolve(root, ...storageKey.split('/'));
    if (!isWithinRoot(root, candidate)) {
      throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage key resolves outside storage root');
    }
    let resolved: string;
    try {
      resolved = await this.fileSystem.realpath(candidate);
    } catch (error) {
      if (isCode(error, 'ENOENT')) {
        try {
          const parent = await this.fileSystem.realpath(path.dirname(candidate));
          if (!isWithinRoot(root, parent)) {
            throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage key resolves outside storage root');
          }
        } catch (parentError) {
          if (parentError instanceof ContentAddressedStoreError) throw parentError;
          if (!isCode(parentError, 'ENOENT')) {
            throw new ContentAddressedStoreError(
              'STORAGE_IO_ERROR',
              `Storage operation failed: ${parentError instanceof Error ? parentError.message : String(parentError)}`,
              { cause: parentError },
            );
          }
        }
        throw new ContentAddressedStoreError('NOT_FOUND', 'Storage object does not exist', { cause: error });
      }
      throw new ContentAddressedStoreError(
        'STORAGE_IO_ERROR',
        `Storage operation failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!isWithinRoot(root, resolved)) {
      throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage key resolves outside storage root');
    }
    const stat = await this.fileSystem.lstat(candidate);
    if (!stat.isFile()) {
      throw new ContentAddressedStoreError('NOT_FOUND', 'Storage object does not exist');
    }
    return resolved;
  }

  private async ensureRoot(): Promise<string> {
    try {
      await this.fileSystem.mkdir(this.root, { recursive: true });
      return await this.fileSystem.realpath(this.root);
    } catch (error) {
      throw new ContentAddressedStoreError(
        'STORAGE_IO_ERROR',
        `Storage operation failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private async ensureDirectoryWithinRoot(root: string, directory: string): Promise<void> {
    if (!isWithinRoot(root, directory)) {
      throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage path resolves outside storage root');
    }
    try {
      await this.fileSystem.mkdir(directory, { recursive: true });
      const resolved = await this.fileSystem.realpath(directory);
      if (!isWithinRoot(root, resolved)) {
        throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage path resolves outside storage root');
      }
    } catch (error) {
      if (error instanceof ContentAddressedStoreError) throw error;
      throw new ContentAddressedStoreError(
        'STORAGE_IO_ERROR',
        `Storage operation failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private async existingObject(root: string, storageKey: string, target: string): Promise<boolean> {
    try {
      const resolved = await this.fileSystem.realpath(target);
      if (!isWithinRoot(root, resolved)) {
        throw new ContentAddressedStoreError('PATH_ESCAPE', 'Storage key resolves outside storage root');
      }
      const stat = await this.fileSystem.lstat(target);
      if (!stat.isFile()) {
        throw new ContentAddressedStoreError('STORAGE_IO_ERROR', 'Storage object path is not a regular file');
      }
      return true;
    } catch (error) {
      if (isCode(error, 'ENOENT')) return false;
      if (error instanceof ContentAddressedStoreError) throw error;
      throw new ContentAddressedStoreError(
        'STORAGE_IO_ERROR',
        `Storage operation failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  private result(
    storageKey: string,
    hash: string,
    byteSize: number,
    detected: DetectedImage,
    created: boolean,
    deduplicated: boolean,
  ): ContentAddressedStoreResult {
    return { storageKey, sha256: hash, ...detected, byteSize, created, deduplicated };
  }
}

function detectImage(bytes: Uint8Array): DetectedImage | undefined {
  if (isPng(bytes)) return parsePng(bytes);
  if (isJpeg(bytes)) return parseJpeg(bytes);
  if (isWebp(bytes)) return parseWebp(bytes);
  return undefined;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 8 && bytes.subarray(0, 8).every((byte, index) => byte === [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][index]);
}

function parsePng(bytes: Uint8Array): DetectedImage | undefined {
  if (bytes.byteLength < 24 || Buffer.from(bytes.subarray(12, 16)).toString('ascii') !== 'IHDR') return undefined;
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  return width > 0 && height > 0 ? { mime: 'image/png', extension: 'png', width, height } : undefined;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function parseJpeg(bytes: Uint8Array): DetectedImage | undefined {
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return undefined;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) return undefined;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 1 >= bytes.byteLength) return undefined;
    const length = readUint16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.byteLength) return undefined;
    if (isJpegFrameMarker(marker) && length >= 7) {
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (width > 0 && height > 0) return { mime: 'image/jpeg', extension: 'jpg', width, height };
      return undefined;
    }
    offset += length;
  }
  return undefined;
}

function isJpegFrameMarker(marker: number): boolean {
  return (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
}

function isWebp(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP';
}

function parseWebp(bytes: Uint8Array): DetectedImage | undefined {
  if (bytes.byteLength < 20) return undefined;
  const chunk = Buffer.from(bytes.subarray(12, 16)).toString('ascii');
  if (chunk === 'VP8X' && bytes.byteLength >= 30) {
    const width = 1 + readUint24LE(bytes, 24);
    const height = 1 + readUint24LE(bytes, 27);
    return { mime: 'image/webp', extension: 'webp', width, height };
  }
  if (chunk === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
    const width = 1 + ((bytes[21] | (bytes[22] << 8)) & 0x3fff);
    const height = 1 + (((bytes[22] >> 6) | (bytes[23] << 2) | (bytes[24] << 10)) & 0x3fff);
    return { mime: 'image/webp', extension: 'webp', width, height };
  }
  if (chunk === 'VP8 ' && bytes.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    const width = readUint16LE(bytes, 26) & 0x3fff;
    const height = readUint16LE(bytes, 28) & 0x3fff;
    if (width > 0 && height > 0) return { mime: 'image/webp', extension: 'webp', width, height };
  }
  return undefined;
}

function inferExtension(originalName: string): string | undefined {
  const name = originalName.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot >= name.length - 1) return undefined;
  const ext = name.slice(dot + 1).toLowerCase();
  return ext === 'jpeg' ? 'jpg' : ext;
}

function validateStorageKey(storageKey: string): void {
  if (!storageKey || path.posix.isAbsolute(storageKey) || path.win32.isAbsolute(storageKey) || storageKey.includes('\\')) {
    throw new ContentAddressedStoreError('INVALID_STORAGE_KEY', 'Storage key must be a relative POSIX path');
  }
  const parts = storageKey.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new ContentAddressedStoreError('INVALID_STORAGE_KEY', 'Storage key contains an unsafe path segment');
  }
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] * 0x1000000 + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}
