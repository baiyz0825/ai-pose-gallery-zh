import fs from 'node:fs';
import path from 'node:path';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const SKIPPED_DIRECTORIES = new Set(['.claude', '.data', '.git', 'node_modules']);

export type LegacyScanError = {
  path: string;
  message: string;
};

export type LegacyCandidate = {
  relativePath: string;
  absolutePath: string;
  variantKind: 'original' | 'thumbnail';
  legacyId: string;
  sourceMetadataJson: string | null;
  metadataStatus: 'pending' | 'parsed';
};

export type LegacyMissingReference = {
  relativePath: string;
  legacyId: string;
  sourceMetadataJson: string | null;
};

export type LegacyScanResult = {
  candidates: LegacyCandidate[];
  missing: LegacyMissingReference[];
  errors: LegacyScanError[];
};

type Manifest = { path: string; value: unknown };
type ManifestMatch = { object: Record<string, unknown>; score: number };

export async function scanLegacy(sourceRoot: string): Promise<LegacyScanResult> {
  const root = path.resolve(sourceRoot);
  const result: LegacyScanResult = { candidates: [], missing: [], errors: [] };
  let rootReal: string;
  try {
    rootReal = await fs.promises.realpath(root);
  } catch (error) {
    result.errors.push({ path: root, message: formatError(error) });
    return result;
  }

  const imageFiles: string[] = [];
  await visit(root, rootReal, imageFiles, result.errors);
  const manifests = await readManifests(root, rootReal, result.errors);
  const manifestIndex = buildManifestIndex(manifests);
  const byRelative = new Set<string>();
  for (const absolutePath of imageFiles) {
    const relativePath = toRelative(root, absolutePath);
    if (!relativePath || byRelative.has(relativePath)) continue;
    byRelative.add(relativePath);
    const match = manifestIndex.get(relativePath) ?? manifestIndex.get(path.posix.basename(relativePath));
    const variantKind = relativePath.split('/').includes('thumbs') ? 'thumbnail' : 'original';
    result.candidates.push({
      relativePath,
      absolutePath,
      variantKind,
      legacyId: legacyIdFor(match?.object, relativePath),
      sourceMetadataJson: match ? JSON.stringify(match.object) : null,
      metadataStatus: match ? 'parsed' : 'pending',
    });
  }

  const found = new Set(byRelative);
  const missing = new Map<string, LegacyMissingReference>();
  for (const manifest of manifests) {
    for (const object of collectObjects(manifest.value)) {
      for (const value of collectStrings(object)) {
        const normalized = normalizeManifestPath(value, root);
        if (!normalized || !isImagePath(normalized)) continue;
        if (isSkippedPath(normalized)) continue;
        if (found.has(normalized)) continue;
        const normalizedRelative = path.posix.normalize(normalized);
        if (path.posix.isAbsolute(normalized) || normalizedRelative === '..' || normalizedRelative.startsWith('../')) {
          result.errors.push({ path: manifest.path, message: `Unsafe manifest image path: ${value}` });
          continue;
        }
        const absolute = path.resolve(rootReal, normalizedRelative);
        if (!isWithin(rootReal, absolute)) {
          result.errors.push({ path: manifest.path, message: `Unsafe manifest image path: ${value}` });
          continue;
        }
        const key = `${normalized}\u0000${JSON.stringify(object)}`;
        if (!missing.has(key)) {
          missing.set(key, {
            relativePath: normalized,
            legacyId: legacyIdFor(object, normalized),
            sourceMetadataJson: JSON.stringify(object),
          });
        }
      }
    }
  }
  result.missing = [...missing.values()];
  return result;
}

async function visit(directory: string, root: string, images: string[], errors: LegacyScanError[]): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(directory, { withFileTypes: true });
  } catch (error) {
    errors.push({ path: directory, message: formatError(error) });
    return;
  }
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      await visit(absolutePath, root, images, errors);
      continue;
    }
    if (entry.isSymbolicLink()) {
      errors.push({ path: toRelative(root, absolutePath), message: 'Symbolic links are not accepted' });
      continue;
    }
    if (!entry.isFile() || !isImagePath(entry.name)) continue;
    try {
      const resolved = await fs.promises.realpath(absolutePath);
      if (!isWithin(root, resolved)) {
        errors.push({ path: toRelative(root, absolutePath), message: 'Path escapes source root' });
        continue;
      }
      images.push(absolutePath);
    } catch (error) {
      errors.push({ path: toRelative(root, absolutePath), message: formatError(error) });
    }
  }
}

async function readManifests(root: string, rootReal: string, errors: LegacyScanError[]): Promise<Manifest[]> {
  const files: string[] = [];
  const dataDirectory = path.join(root, 'data');
  try {
    await collectJsonFiles(dataDirectory, rootReal, files, errors);
  } catch {
    // collectJsonFiles records all filesystem errors.
  }
  const rootManifest = path.join(root, 'manifest.json');
  try {
    const stat = await fs.promises.lstat(rootManifest);
    if (stat.isFile()) files.push(rootManifest);
  } catch (error) {
    if (!isCode(error, 'ENOENT')) errors.push({ path: 'manifest.json', message: formatError(error) });
  }

  const manifests: Manifest[] = [];
  for (const file of files) {
    try {
      const value = JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown;
      manifests.push({ path: toRelative(root, file), value });
    } catch (error) {
      errors.push({ path: toRelative(root, file), message: `JSON parse failed: ${formatError(error)}` });
    }
  }
  return manifests;
}

async function collectJsonFiles(directory: string, root: string, files: string[], errors: LegacyScanError[]): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (!isCode(error, 'ENOENT')) errors.push({ path: toRelative(root, directory), message: formatError(error) });
    return;
  }
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      await collectJsonFiles(absolutePath, root, files, errors);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) files.push(absolutePath);
  }
}

function buildManifestIndex(manifests: Manifest[]): Map<string, ManifestMatch> {
  const index = new Map<string, ManifestMatch>();
  for (const manifest of manifests) {
    for (const object of collectObjects(manifest.value)) {
      for (const value of collectStrings(object)) {
        const normalized = normalizeManifestPath(value);
        if (!normalized || !isImagePath(normalized)) continue;
        const candidates = [normalized, path.posix.basename(normalized)];
        for (const key of candidates) {
          const existing = index.get(key);
          if (!existing || existing.score < (key === normalized ? 3 : 1)) {
            index.set(key, { object, score: key === normalized ? 3 : 1 });
          }
        }
      }
    }
  }
  return index;
}

function findManifestMatch(relativePath: string, manifests: Manifest[]): ManifestMatch | undefined {
  let best: ManifestMatch | undefined;
  for (const manifest of manifests) {
    for (const object of collectObjects(manifest.value)) {
      let score = 0;
      for (const value of collectStrings(object)) {
        const normalized = normalizeManifestPath(value);
        if (normalized === relativePath) score = Math.max(score, 3);
        else if (path.posix.basename(normalized) === path.posix.basename(relativePath)) score = Math.max(score, 1);
      }
      if (score > (best?.score ?? 0)) best = { object, score };
    }
  }
  return best;
}

function collectObjects(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(collectObjects);
  const object = value as Record<string, unknown>;
  return [object, ...Object.values(object).flatMap(collectObjects)];
}

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value as Record<string, unknown>).flatMap(collectStrings);
}

function legacyIdFor(object: Record<string, unknown> | undefined, fallback: string): string {
  for (const key of ['id', 'legacyId', 'key']) {
    const value = object?.[key];
    if (typeof value === 'string' || typeof value === 'number') return String(value);
  }
  return fallback;
}

function normalizeManifestPath(value: string, root?: string): string {
  const normalized = value.replaceAll('\\', '/').trim();
  if (!normalized || /^[a-z]+:\/\//i.test(normalized)) return '';
  if (root && path.isAbsolute(normalized)) {
    const relative = path.relative(root, normalized).replaceAll(path.sep, '/');
    return relative.startsWith('../') || relative === '..' ? normalized : relative;
  }
  return normalized.replace(/^\.\//, '').replace(/^\//, '');
}

function isImagePath(value: string): boolean {
  const extension = path.posix.extname(value).slice(1).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension);
}

function isSkippedPath(value: string): boolean {
  const first = value.replaceAll('\\', '/').split('/')[0];
  return SKIPPED_DIRECTORIES.has(first);
}

function toRelative(root: string, absolutePath: string): string {
  return path.relative(root, absolutePath).replaceAll(path.sep, '/');
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code;
}
