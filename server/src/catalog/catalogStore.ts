import { readFile, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';

const MANIFEST_NAME = 'manifest.json';
const MANIFEST_FORMAT = 'ai-pose-gallery.catalog';

export type CatalogManifest = Readonly<{
  format: typeof MANIFEST_FORMAT;
  version: 1;
  release: string;
  roots: readonly string[];
}>;

export type CatalogStoreErrorCode =
  | 'INVALID_MANIFEST'
  | 'INVALID_PATH'
  | 'PATH_ESCAPE'
  | 'NOT_FOUND'
  | 'STORAGE_IO_ERROR';

export class CatalogStoreError extends Error {
  readonly code: CatalogStoreErrorCode;

  constructor(code: CatalogStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CatalogStoreError';
    this.code = code;
  }
}

export class CatalogStore {
  private readonly root: string;
  private manifestPromise: Promise<CatalogManifest> | undefined;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async assertReady(): Promise<void> {
    await this.manifest();
  }

  async manifest(): Promise<CatalogManifest> {
    this.manifestPromise ??= this.loadManifest();
    return this.manifestPromise;
  }

  async read(relativePath: string): Promise<Uint8Array> {
    const manifest = await this.manifest();
    const safePath = validateRelativePath(relativePath);
    if (!isManifestPath(safePath) && !manifest.roots.some((root) => safePath.startsWith(`${root}/`))) {
      throw new CatalogStoreError('INVALID_PATH', 'Catalog path is outside the manifest roots');
    }

    const root = await this.realRoot();
    const candidate = path.resolve(root, ...safePath.split('/'));
    if (!isWithinRoot(root, candidate)) {
      throw new CatalogStoreError('PATH_ESCAPE', 'Catalog path resolves outside the catalog root');
    }

    let resolved: string;
    try {
      resolved = await realpath(candidate);
    } catch (error) {
      if (isCode(error, 'ENOENT')) {
        try {
          const parent = await realpath(path.dirname(candidate));
          if (!isWithinRoot(root, parent)) {
            throw new CatalogStoreError('PATH_ESCAPE', 'Catalog path resolves outside the catalog root');
          }
        } catch (parentError) {
          if (parentError instanceof CatalogStoreError) throw parentError;
          if (!isCode(parentError, 'ENOENT')) {
            throw new CatalogStoreError('STORAGE_IO_ERROR', `Catalog parent could not be resolved: ${errorMessage(parentError)}`, { cause: parentError });
          }
        }
        throw new CatalogStoreError('NOT_FOUND', 'Catalog file does not exist', { cause: error });
      }
      throw new CatalogStoreError('STORAGE_IO_ERROR', `Catalog path could not be resolved: ${errorMessage(error)}`, { cause: error });
    }
    if (!isWithinRoot(root, resolved)) {
      throw new CatalogStoreError('PATH_ESCAPE', 'Catalog path resolves outside the catalog root');
    }

    try {
      const stat = await lstat(candidate);
      if (!stat.isFile()) throw new CatalogStoreError('NOT_FOUND', 'Catalog path is not a regular file');
      return await readFile(resolved);
    } catch (error) {
      if (error instanceof CatalogStoreError) throw error;
      throw new CatalogStoreError('STORAGE_IO_ERROR', `Catalog file could not be read: ${errorMessage(error)}`, { cause: error });
    }
  }

  private async loadManifest(): Promise<CatalogManifest> {
    let raw: string;
    try {
      const root = await this.realRoot();
      raw = await readFile(path.join(root, MANIFEST_NAME), 'utf8');
    } catch (error) {
      throw new CatalogStoreError('INVALID_MANIFEST', `Catalog manifest could not be read: ${errorMessage(error)}`, { cause: error });
    }

    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw new CatalogStoreError('INVALID_MANIFEST', `Catalog manifest is not valid JSON: ${errorMessage(error)}`, { cause: error });
    }
    return validateManifest(value);
  }

  private async realRoot(): Promise<string> {
    try {
      return await realpath(this.root);
    } catch (error) {
      throw new CatalogStoreError('STORAGE_IO_ERROR', `Catalog root could not be resolved: ${errorMessage(error)}`, { cause: error });
    }
  }
}

export class CatalogRepository {
  constructor(private readonly store: CatalogStore) {}

  manifest(): Promise<CatalogManifest> {
    return this.store.manifest();
  }

  assertReady(): Promise<void> {
    return this.store.assertReady();
  }

  read(relativePath: string): Promise<Uint8Array> {
    return this.store.read(relativePath);
  }

  async readJson<T>(relativePath: string): Promise<T> {
    const bytes = await this.read(relativePath);
    try {
      return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
    } catch (error) {
      throw new CatalogStoreError('STORAGE_IO_ERROR', `Catalog JSON could not be parsed: ${errorMessage(error)}`, { cause: error });
    }
  }
}

function validateManifest(value: unknown): CatalogManifest {
  if (!isRecord(value) || value.format !== MANIFEST_FORMAT || value.version !== 1 || typeof value.release !== 'string' || !value.release.trim() || !Array.isArray(value.roots)) {
    throw new CatalogStoreError('INVALID_MANIFEST', 'Catalog manifest must contain format, version, release, and roots');
  }
  const roots = value.roots;
  if (roots.length === 0 || roots.some((root) => typeof root !== 'string' || !isRootName(root))) {
    throw new CatalogStoreError('INVALID_MANIFEST', 'Catalog manifest roots must be non-empty directory names');
  }
  const uniqueRoots = [...new Set(roots)];
  if (uniqueRoots.length !== roots.length) {
    throw new CatalogStoreError('INVALID_MANIFEST', 'Catalog manifest roots must be unique');
  }
  return Object.freeze({
    format: MANIFEST_FORMAT,
    version: 1,
    release: value.release,
    roots: Object.freeze(uniqueRoots),
  });
}

function validateRelativePath(value: string): string {
  if (!value || path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || value.includes('\\')) {
    throw new CatalogStoreError('INVALID_PATH', 'Catalog path must be a relative POSIX path');
  }
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new CatalogStoreError('INVALID_PATH', 'Catalog path contains an unsafe path segment');
  }
  return value;
}

function isManifestPath(value: string): boolean {
  return value === MANIFEST_NAME;
}

function isRootName(value: string): boolean {
  return value.length > 0 && value !== '.' && value !== '..' && !value.includes('/') && !value.includes('\\');
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
