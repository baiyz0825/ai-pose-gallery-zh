import type { AssetRecord } from '../db/repositories/assetsRepository.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import type { SqliteDatabase } from '../db/database.js';
import {
  WardrobeRepository,
  type WardrobeItemRecord,
  type WardrobeItemVersionRecord,
} from './wardrobeRepository.js';

const CATEGORIES = new Set(['upper', 'lower', 'onepiece', 'outerwear', 'underwear', 'socks', 'shoes', 'accessory', 'other']);
const STATUSES = new Set(['draft', 'confirmed', 'archived']);
const CREATE_FIELDS = new Set(['slug', 'name', 'category', 'status', 'tags', 'attributes', 'assetId']);
const VERSION_FIELDS = new Set(['name', 'category', 'status', 'tags', 'attributes', 'assetId']);

export type WardrobePayload = {
  slug?: unknown;
  name?: unknown;
  category?: unknown;
  status?: unknown;
  tags?: unknown;
  attributes?: unknown;
  assetId?: unknown;
};

export type WardrobeVersionPayload = Omit<WardrobePayload, 'slug'>;

export type WardrobeItemView = {
  id: string;
  slug: string;
  status: string;
  createdAt: string;
  currentVersion: WardrobeVersionView;
};

export type WardrobeVersionView = {
  id: string;
  version: number;
  assetId: string;
  createdAt: string;
  assetContentUrl: string;
  name?: string;
  category?: string;
  status?: string;
  tags?: string[];
  attributes?: unknown;
};

export class WardrobeServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR' | 'ASSET_NOT_FOUND' | 'ITEM_NOT_FOUND' | 'ITEM_CONFLICT' | 'INVALID_SNAPSHOT' | 'DATA_UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'WardrobeServiceError';
  }
}

function fail(message: string): never {
  throw new WardrobeServiceError('VALIDATION_ERROR', message);
}

function validateString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) fail(`${field} must be ${min}-${max} characters after trimming`);
  return normalized;
}

function validateSlug(value: unknown): string {
  const slug = validateString(value, 'slug', 1, 120);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) fail('slug must contain lowercase letters, numbers, and hyphens');
  return slug;
}

function validateCategory(value: unknown): string {
  if (typeof value !== 'string' || !CATEGORIES.has(value)) fail(`category must be one of ${[...CATEGORIES].sort().join(', ')}`);
  return value;
}

function validateStatus(value: unknown): string {
  if (typeof value !== 'string' || !STATUSES.has(value)) fail(`status must be one of ${[...STATUSES].sort().join(', ')}`);
  return value;
}

function validateTags(value: unknown): string[] {
  if (!Array.isArray(value)) fail('tags must be a list');
  const result: string[] = [];
  const seen = new Set<string>();
  for (const tagValue of value) {
    const tag = validateString(tagValue, 'tag', 1, 40);
    if (!seen.has(tag)) {
      seen.add(tag);
      result.push(tag);
    }
  }
  if (result.length > 30) fail('tags must contain at most 30 values');
  return result;
}

function cloneJsonSafe(value: unknown, active = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('attributes must contain finite numbers');
    return value;
  }
  if (Array.isArray(value)) {
    if (active.has(value)) fail('attributes must not contain cyclic containers');
    active.add(value);
    try {
      return value.map((entry) => cloneJsonSafe(entry, active));
    } finally {
      active.delete(value);
    }
  }
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const prototype = Object.getPrototypeOf(object);
    if (prototype !== Object.prototype && prototype !== null) fail('attributes must contain only JSON-safe values');
    if (active.has(object)) fail('attributes must not contain cyclic containers');
    active.add(object);
    try {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(object)) {
        Object.defineProperty(result, key, {
          value: cloneJsonSafe(entry, active),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return result;
    } finally {
      active.delete(object);
    }
  }
  fail('attributes must contain only JSON-safe values');
}

function ensureObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('request body must be an object');
  return value as Record<string, unknown>;
}

function rejectUnknown(payload: Record<string, unknown>, fields: Set<string>): void {
  for (const key of Object.keys(payload)) if (!fields.has(key)) fail(`unknown field: ${key}`);
}

function normalizeCreate(input: unknown): {
  slug: string;
  name: string;
  category: string;
  status: string;
  tags: string[];
  attributes?: unknown;
  assetId: string;
} {
  const payload = ensureObject(input);
  rejectUnknown(payload, CREATE_FIELDS);
  if (!('slug' in payload)) fail('slug is required');
  if (!('name' in payload)) fail('name is required');
  if (!('category' in payload)) fail('category is required');
  if (!('assetId' in payload)) fail('assetId is required');
  const assetId = validateString(payload.assetId, 'assetId', 1, 200);
  const normalized: ReturnType<typeof normalizeCreate> = {
    slug: validateSlug(payload.slug),
    name: validateString(payload.name, 'name', 1, 120),
    category: validateCategory(payload.category),
    status: 'draft',
    tags: [],
    assetId,
  };
  if ('status' in payload) normalized.status = validateStatus(payload.status);
  if ('tags' in payload) normalized.tags = validateTags(payload.tags);
  if ('attributes' in payload) normalized.attributes = cloneJsonSafe(payload.attributes);
  return normalized;
}

function normalizeVersion(input: unknown, previous: Record<string, unknown>): {
  name: string;
  category: string;
  status: string;
  tags: string[];
  attributes?: unknown;
  assetId: string;
} {
  const payload = ensureObject(input);
  rejectUnknown(payload, VERSION_FIELDS);
  if (Object.keys(payload).length === 0) fail('version payload must not be empty');
  const merged: Record<string, unknown> = { ...previous, ...payload };
  const result: ReturnType<typeof normalizeVersion> = {
    name: validateString(merged.name, 'name', 1, 120),
    category: validateCategory(merged.category),
    status: validateStatus(merged.status ?? 'draft'),
    tags: validateTags(merged.tags ?? []),
    assetId: validateString(merged.assetId, 'assetId', 1, 200),
  };
  if ('attributes' in merged) result.attributes = cloneJsonSafe(merged.attributes);
  return result;
}

function snapshotObject(version: WardrobeItemVersionRecord): Record<string, unknown> {
  if (version.snapshot === null || typeof version.snapshot !== 'object' || Array.isArray(version.snapshot)) {
    throw new WardrobeServiceError('INVALID_SNAPSHOT', 'Stored wardrobe snapshot is invalid');
  }
  const snapshot = version.snapshot as Record<string, unknown>;
  try {
    for (const field of ['name', 'category', 'status', 'tags', 'assetId']) {
      if (!Object.prototype.hasOwnProperty.call(snapshot, field)) {
        throw new WardrobeServiceError('INVALID_SNAPSHOT', `Stored wardrobe snapshot is missing ${field}`);
      }
    }
    validateString(snapshot.name, 'name', 1, 120);
    validateCategory(snapshot.category);
    validateStatus(snapshot.status);
    validateTags(snapshot.tags);
    const snapshotAssetId = validateString(snapshot.assetId, 'assetId', 1, 200);
    if (version.assetId !== null && snapshotAssetId !== version.assetId) {
      throw new WardrobeServiceError('INVALID_SNAPSHOT', 'Stored wardrobe snapshot assetId is inconsistent');
    }
    if (Object.prototype.hasOwnProperty.call(snapshot, 'attributes')) cloneJsonSafe(snapshot.attributes);
  } catch (error) {
    if (error instanceof WardrobeServiceError && error.code === 'INVALID_SNAPSHOT') throw error;
    throw new WardrobeServiceError('INVALID_SNAPSHOT', 'Stored wardrobe snapshot is invalid');
  }
  return snapshot;
}

export class WardrobeService {
  private readonly assets: AssetsRepository;
  private readonly wardrobe: WardrobeRepository;

  public constructor(private readonly database: SqliteDatabase, private readonly contentBase = '/api/assets') {
    this.assets = new AssetsRepository(database);
    this.wardrobe = new WardrobeRepository(database);
  }

  public list(includeArchived = false): WardrobeItemView[] {
    return this.wardrobe.listCurrentVersions(includeArchived).map(({ item, version }) => this.toView(item, version));
  }

  public find(id: string): WardrobeItemView | undefined {
    const item = this.wardrobe.findItemById(id);
    if (!item || item.status === 'archived') return undefined;
    const version = this.wardrobe.findCurrentVersion(id);
    return version ? this.toView(item, version) : undefined;
  }

  public create(input: unknown): WardrobeItemView {
    const normalized = normalizeCreate(input);
    if (!this.assets.findById(normalized.assetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }
    if (this.wardrobe.findItemBySlug(normalized.slug)) {
      throw new WardrobeServiceError('ITEM_CONFLICT', 'An item with this slug already exists');
    }
    try {
      const created = this.wardrobe.createItemWithVersion(normalized.slug, normalized.assetId, {
        name: normalized.name,
        category: normalized.category,
        status: normalized.status,
        tags: normalized.tags,
        ...(normalized.attributes === undefined ? {} : { attributes: normalized.attributes }),
        assetId: normalized.assetId,
      });
      return this.toView(created.item, created.version);
    } catch (error) {
      if (isSqliteConstraint(error)) throw new WardrobeServiceError('ITEM_CONFLICT', 'An item with this slug already exists');
      throw error;
    }
  }

  public createVersion(id: string, input: unknown): WardrobeItemView {
    const item = this.wardrobe.findItemById(id);
    if (!item || item.status === 'archived') {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    const current = this.wardrobe.findCurrentVersion(id);
    if (!current) throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item has no version');
    const previous = snapshotObject(current);
    const normalized = normalizeVersion(input, previous);
    if (!this.assets.findById(normalized.assetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }
    const version = this.wardrobe.createVersion(id, normalized.assetId, {
      name: normalized.name,
      category: normalized.category,
      status: normalized.status,
      tags: normalized.tags,
      ...(normalized.attributes === undefined ? {} : { attributes: normalized.attributes }),
      assetId: normalized.assetId,
    });
    return this.toView(item, version);
  }

  public archive(id: string): void {
    const existing = this.wardrobe.findItemById(id);
    if (!existing || existing.status === 'archived') {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    this.wardrobe.archiveItem(id);
  }

  private toView(item: WardrobeItemRecord, version: WardrobeItemVersionRecord): WardrobeItemView {
    const snapshot = snapshotObject(version);
    if (version.assetId === null) {
      throw new WardrobeServiceError('DATA_UNAVAILABLE', 'Referenced wardrobe asset is unavailable');
    }
    const output: WardrobeVersionView = {
      id: version.id,
      version: version.version,
      assetId: version.assetId,
      createdAt: version.createdAt,
      assetContentUrl: `${this.contentBase}/${encodeURIComponent(version.assetId)}/content`,
    };
    for (const field of ['name', 'category', 'status', 'tags', 'attributes'] as const) {
      if (field in snapshot) output[field] = snapshot[field] as never;
    }
    return {
      id: item.id,
      slug: item.slug,
      status: item.status === 'archived' ? 'archived' : snapshot.status as string,
      createdAt: item.createdAt,
      currentVersion: output,
    };
  }
}

function isSqliteConstraint(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/.test(error.message);
}

export function assetSummary(asset: AssetRecord, contentBase = '/api/assets'): Record<string, unknown> {
  return {
    id: asset.id,
    kind: asset.kind,
    source: asset.source,
    sha256: asset.sha256,
    mime: asset.mime,
    extension: asset.extension,
    byteSize: asset.byteSize,
    width: asset.width,
    height: asset.height,
    metadataStatus: asset.metadataStatus,
    createdAt: asset.createdAt,
    contentUrl: `${contentBase}/${encodeURIComponent(asset.id)}/content`,
  };
}
