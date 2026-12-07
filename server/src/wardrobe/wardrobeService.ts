import { randomUUID } from 'node:crypto';
import type { AssetRecord } from '../db/repositories/assetsRepository.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { assertUtcIso, type SqliteDatabase } from '../db/database.js';
import { CategoryRepository } from './categoryRepository.js';
import {
  WardrobeRepository,
  type WardrobeItemMetadata,
  type WardrobeItemRecord,
  type WardrobeItemVersionRecord,
  type WardrobeSeason,
  type WardrobeWearStatus,
} from './wardrobeRepository.js';

const LEGACY_CATEGORIES = new Set(['upper', 'lower', 'onepiece', 'outerwear', 'underwear', 'socks', 'shoes', 'accessory', 'other']);
const STATUSES = new Set(['draft', 'confirmed', 'archived']);
const WEAR_STATUSES = new Set<WardrobeWearStatus>(['可穿', '在洗', '待熨']);
const SEASONS = new Set<WardrobeSeason>(['春秋', '夏季', '冬季', '四季']);

const CREATE_FIELDS = new Set([
  'slug', 'name', 'category', 'status', 'tags', 'attributes', 'assetId', 'cutoutAssetId', 'standardizedAssetId',
  'favorite', 'wearStatus', 'season', 'colorHex', 'colorName', 'size', 'material', 'lastWornAt', 'wearCount',
]);
const VERSION_FIELDS = new Set(['name', 'category', 'status', 'tags', 'attributes', 'assetId', 'cutoutAssetId', 'standardizedAssetId']);
const METADATA_FIELDS = new Set([
  'favorite', 'wearStatus', 'season', 'colorHex', 'colorName', 'size', 'material', 'wearCount', 'lastWornAt',
]);
const PATCH_FIELDS = new Set([...VERSION_FIELDS, ...METADATA_FIELDS]);

export type WardrobePayload = {
  slug?: unknown;
  name?: unknown;
  category?: unknown;
  status?: unknown;
  tags?: unknown;
  attributes?: unknown;
  assetId?: unknown;
  cutoutAssetId?: unknown;
  standardizedAssetId?: unknown;
  favorite?: unknown;
  wearStatus?: unknown;
  season?: unknown;
  colorHex?: unknown;
  colorName?: unknown;
  size?: unknown;
  material?: unknown;
  lastWornAt?: unknown;
  wearCount?: unknown;
};

export type WardrobeVersionPayload = Omit<WardrobePayload, 'slug'>;

export type WardrobeListFilter = {
  includeArchived?: boolean;
  status?: 'active' | 'idle' | 'archived';
  category?: string;
  season?: string;
  q?: string;
};

export type WardrobeHealthView = {
  score: number;
  activeCount: number;
  outfitCount: number;
  idleCount: number;
  idleItems: WardrobeItemView[];
  categoryDistribution: Record<string, number>;
  statusDistribution: Record<string, number>;
};

export type WardrobeItemView = {
  id: string;
  slug: string;
  status: string;
  favorite: boolean;
  wearCount: number;
  lastWornAt: string | null;
  lastWornDays: number | null;
  wearStatus: WardrobeWearStatus;
  season: WardrobeSeason;
  colorHex: string;
  colorName: string;
  size: string;
  material: string;
  archivedAt: string | null;
  createdAt: string;
  currentVersion: WardrobeVersionView;
};

export type WardrobeVersionView = {
  id: string;
  version: number;
  assetId: string;
  createdAt: string;
  assetContentUrl: string;
  cutoutAssetId?: string | null;
  cutoutContentUrl?: string | null;
  standardizedAssetId?: string | null;
  standardizedContentUrl?: string | null;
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

function validateMetadataFields(payload: Record<string, unknown>): WardrobeItemMetadata {
  const meta: WardrobeItemMetadata = {};
  if ('favorite' in payload && payload.favorite !== undefined) {
    if (typeof payload.favorite !== 'boolean') fail('favorite must be a boolean');
    meta.favorite = payload.favorite;
  }
  if ('wearCount' in payload && payload.wearCount !== undefined) {
    if (!Number.isInteger(payload.wearCount) || (payload.wearCount as number) < 0) {
      fail('wearCount must be a non-negative integer');
    }
    meta.wearCount = payload.wearCount as number;
  }
  if ('lastWornAt' in payload) {
    if (payload.lastWornAt === null || payload.lastWornAt === undefined) {
      meta.lastWornAt = null;
    } else if (typeof payload.lastWornAt === 'string') {
      try {
        assertUtcIso(payload.lastWornAt, 'lastWornAt');
      } catch (error) {
        fail(error instanceof Error ? error.message : 'lastWornAt must be a valid UTC ISO timestamp');
      }
      meta.lastWornAt = payload.lastWornAt;
    } else {
      fail('lastWornAt must be a UTC ISO string or null');
    }
  }
  if ('wearStatus' in payload && payload.wearStatus !== undefined) {
    if (typeof payload.wearStatus !== 'string' || !WEAR_STATUSES.has(payload.wearStatus as WardrobeWearStatus)) {
      fail(`wearStatus must be one of ${[...WEAR_STATUSES].join(', ')}`);
    }
    meta.wearStatus = payload.wearStatus as WardrobeWearStatus;
  }
  if ('season' in payload && payload.season !== undefined) {
    if (typeof payload.season !== 'string' || !SEASONS.has(payload.season as WardrobeSeason)) {
      fail(`season must be one of ${[...SEASONS].join(', ')}`);
    }
    meta.season = payload.season as WardrobeSeason;
  }
  if ('colorHex' in payload && payload.colorHex !== undefined) {
    const colorHex = validateString(payload.colorHex, 'colorHex', 2, 20);
    if (!/^#[0-9a-fA-F]{3,8}$/.test(colorHex)) fail('colorHex must be a valid hex color');
    meta.colorHex = colorHex;
  }
  if ('colorName' in payload && payload.colorName !== undefined) {
    meta.colorName = validateString(payload.colorName, 'colorName', 1, 40);
  }
  if ('size' in payload && payload.size !== undefined) {
    meta.size = validateString(payload.size, 'size', 1, 32);
  }
  if ('material' in payload && payload.material !== undefined) {
    meta.material = validateString(payload.material, 'material', 0, 64);
  }
  return meta;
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

function computeLastWornDays(lastWornAt: string | null): number | null {
  if (!lastWornAt) return null;
  const parsed = Date.parse(lastWornAt);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((Date.now() - parsed) / 86_400_000));
}

export class WardrobeService {
  private readonly assets: AssetsRepository;
  private readonly wardrobe: WardrobeRepository;
  private readonly categories: CategoryRepository;

  public constructor(private readonly database: SqliteDatabase, private readonly contentBase = '/api/assets') {
    this.assets = new AssetsRepository(database);
    this.wardrobe = new WardrobeRepository(database);
    this.categories = new CategoryRepository(database);
  }

  public list(filterOrIncludeArchived: boolean | WardrobeListFilter = false): WardrobeItemView[] {
    const filter: WardrobeListFilter = typeof filterOrIncludeArchived === 'boolean'
      ? { includeArchived: filterOrIncludeArchived }
      : filterOrIncludeArchived;

    const includeArchived = filter.status === 'archived' ? true : (filter.includeArchived ?? false);
    let views = this.wardrobe.listCurrentVersions(includeArchived).map(({ item, version }) => this.toView(item, version));

    if (filter.status === 'archived') {
      views = views.filter((item) => item.status === 'archived');
    } else if (filter.status === 'active') {
      views = views.filter((item) => item.status !== 'archived');
    } else if (filter.status === 'idle') {
      views = views.filter((item) => item.status !== 'archived' && item.lastWornDays !== null && item.lastWornDays >= 90);
    }

    if (filter.category && filter.category.trim() !== '') {
      const rawCat = filter.category.trim();
      const matchedCat = this.categories.findByNameOrLegacyKey(rawCat);
      views = views.filter((item) => {
        const cat = item.currentVersion.category;
        if (matchedCat) {
          return cat === matchedCat.name || (matchedCat.legacyKey !== null && cat === matchedCat.legacyKey);
        }
        return cat === rawCat;
      });
    }

    if (filter.season && filter.season.trim() !== '') {
      const season = filter.season.trim();
      views = views.filter((item) => item.season === season);
    }

    if (filter.q && filter.q.trim() !== '') {
      const matchedIds = this.wardrobe.searchItemIds(filter.q);
      views = views.filter((item) => matchedIds.has(item.id));
    }

    return views;
  }

  public find(id: string): WardrobeItemView | undefined {
    const item = this.wardrobe.findItemById(id);
    if (!item || item.status === 'archived') return undefined;
    const version = this.wardrobe.findCurrentVersion(id);
    return version ? this.toView(item, version) : undefined;
  }

  public create(input: unknown): WardrobeItemView {
    const payload = ensureObject(input);
    rejectUnknown(payload, CREATE_FIELDS);
    if (!('name' in payload)) fail('name is required');
    if (!('category' in payload)) fail('category is required');
    if (!('assetId' in payload)) fail('assetId is required');

    const name = validateString(payload.name, 'name', 1, 120);
    const category = this.validateCategory(payload.category);
    const assetId = validateString(payload.assetId, 'assetId', 1, 200);
    const status = 'status' in payload && payload.status !== undefined ? validateStatus(payload.status) : 'draft';
    const tags = 'tags' in payload && payload.tags !== undefined ? validateTags(payload.tags) : [];
    const attributes = 'attributes' in payload ? cloneJsonSafe(payload.attributes) : undefined;

    let cutoutAssetId: string | undefined;
    if ('cutoutAssetId' in payload && payload.cutoutAssetId !== undefined && payload.cutoutAssetId !== null) {
      cutoutAssetId = validateString(payload.cutoutAssetId, 'cutoutAssetId', 1, 200);
    }
    let standardizedAssetId: string | undefined;
    if ('standardizedAssetId' in payload && payload.standardizedAssetId !== undefined && payload.standardizedAssetId !== null) {
      standardizedAssetId = validateString(payload.standardizedAssetId, 'standardizedAssetId', 1, 200);
    }

    const metadata = validateMetadataFields(payload);

    let slug: string;
    if ('slug' in payload && payload.slug !== undefined) {
      slug = validateSlug(payload.slug);
    } else {
      slug = this.generateUniqueSlug(name);
    }

    if (!this.assets.findById(assetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }
    if (cutoutAssetId && !this.assets.findById(cutoutAssetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced cutout asset was not found');
    }
    if (standardizedAssetId && !this.assets.findById(standardizedAssetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced standardized asset was not found');
    }
    if (this.wardrobe.findItemBySlug(slug)) {
      throw new WardrobeServiceError('ITEM_CONFLICT', 'An item with this slug already exists');
    }

    try {
      const created = this.wardrobe.createItemWithVersion(
        slug,
        assetId,
        {
          name,
          category,
          status,
          tags,
          ...(attributes === undefined ? {} : { attributes }),
          assetId,
          ...(cutoutAssetId ? { cutoutAssetId } : {}),
          ...(standardizedAssetId ? { standardizedAssetId } : {}),
        },
        undefined,
        metadata,
      );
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
    const previous = snapshotObject(current, this.acceptedCategories());

    const payload = ensureObject(input);
    rejectUnknown(payload, VERSION_FIELDS);
    if (Object.keys(payload).length === 0) fail('version payload must not be empty');
    const normalized = this.normalizeVersionPayload(payload, previous);

    if (!this.assets.findById(normalized.assetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
    }
    if (normalized.cutoutAssetId && !this.assets.findById(normalized.cutoutAssetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced cutout asset was not found');
    }
    if (normalized.standardizedAssetId && !this.assets.findById(normalized.standardizedAssetId)) {
      throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced standardized asset was not found');
    }

    const version = this.wardrobe.createVersion(id, normalized.assetId, {
      name: normalized.name,
      category: normalized.category,
      status: normalized.status,
      tags: normalized.tags,
      ...(normalized.attributes === undefined ? {} : { attributes: normalized.attributes }),
      assetId: normalized.assetId,
      ...(normalized.cutoutAssetId ? { cutoutAssetId: normalized.cutoutAssetId } : {}),
      ...(normalized.standardizedAssetId ? { standardizedAssetId: normalized.standardizedAssetId } : {}),
    });
    return this.toView(item, version);
  }

  public update(id: string, input: unknown): WardrobeItemView {
    const item = this.wardrobe.findItemById(id);
    if (!item || item.status === 'archived') {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    const current = this.wardrobe.findCurrentVersion(id);
    if (!current) throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item has no version');
    const previous = snapshotObject(current, this.acceptedCategories());

    const payload = ensureObject(input);
    rejectUnknown(payload, PATCH_FIELDS);
    if (Object.keys(payload).length === 0) fail('update payload must not be empty');

    const versionPayload: Record<string, unknown> = {};
    const metadataPayload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (VERSION_FIELDS.has(key)) versionPayload[key] = value;
      if (METADATA_FIELDS.has(key)) metadataPayload[key] = value;
    }

    const metadataPatch = validateMetadataFields(metadataPayload);
    let normalizedVersion: ReturnType<WardrobeService['normalizeVersionPayload']> | undefined;
    if (Object.keys(versionPayload).length > 0) {
      normalizedVersion = this.normalizeVersionPayload(versionPayload, previous);
      if (!this.assets.findById(normalizedVersion.assetId)) {
        throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced asset was not found');
      }
      if (normalizedVersion.cutoutAssetId && !this.assets.findById(normalizedVersion.cutoutAssetId)) {
        throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced cutout asset was not found');
      }
      if (normalizedVersion.standardizedAssetId && !this.assets.findById(normalizedVersion.standardizedAssetId)) {
        throw new WardrobeServiceError('ASSET_NOT_FOUND', 'Referenced standardized asset was not found');
      }
    }

    if (Object.keys(metadataPatch).length > 0) {
      this.wardrobe.updateItemMetadata(id, metadataPatch);
    }
    if (normalizedVersion) {
      this.wardrobe.createVersion(id, normalizedVersion.assetId, {
        name: normalizedVersion.name,
        category: normalizedVersion.category,
        status: normalizedVersion.status,
        tags: normalizedVersion.tags,
        ...(normalizedVersion.attributes === undefined ? {} : { attributes: normalizedVersion.attributes }),
        assetId: normalizedVersion.assetId,
        ...(normalizedVersion.cutoutAssetId ? { cutoutAssetId: normalizedVersion.cutoutAssetId } : {}),
        ...(normalizedVersion.standardizedAssetId ? { standardizedAssetId: normalizedVersion.standardizedAssetId } : {}),
      });
    }

    return this.find(id) as WardrobeItemView;
  }

  public archive(id: string): void {
    const existing = this.wardrobe.findItemById(id);
    if (!existing || existing.status === 'archived') {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    this.wardrobe.archiveItem(id);
  }

  public restore(id: string): WardrobeItemView {
    const existing = this.wardrobe.findItemById(id);
    if (!existing) {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    const restored = this.wardrobe.restoreItem(id);
    const version = restored ? this.wardrobe.findCurrentVersion(id) : undefined;
    if (!restored || !version) {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    return this.toView(restored, version);
  }

  public wear(id: string): WardrobeItemView {
    const existing = this.wardrobe.findItemById(id);
    if (!existing || existing.status === 'archived') {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    const updated = this.wardrobe.recordWear(id);
    const version = updated ? this.wardrobe.findCurrentVersion(id) : undefined;
    if (!updated || !version) {
      throw new WardrobeServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    return this.toView(updated, version);
  }

  public health(): WardrobeHealthView {
    const activeItems = this.list({ includeArchived: false });
    const outfitCount = (
      this.database.prepare('SELECT COUNT(*) AS cnt FROM outfits WHERE deleted_at IS NULL').get() as { cnt: number }
    ).cnt;
    const idleItems = activeItems.filter((item) => item.lastWornDays !== null && item.lastWornDays >= 90);

    const categoryDistribution: Record<string, number> = {};
    const statusDistribution: Record<string, number> = {
      可穿: 0,
      在洗: 0,
      待熨: 0,
    };

    for (const item of activeItems) {
      const rawCat = item.currentVersion.category ?? '其他';
      const resolvedCat = this.categories.findByNameOrLegacyKey(rawCat)?.name ?? rawCat;
      categoryDistribution[resolvedCat] = (categoryDistribution[resolvedCat] ?? 0) + 1;
      statusDistribution[item.wearStatus] = (statusDistribution[item.wearStatus] ?? 0) + 1;
    }

    const distinctCategories = Object.keys(categoryDistribution).length;
    const categoryScore = Math.min(20, Math.round((Math.min(distinctCategories, 5) / 5) * 20));
    const idleRatio = activeItems.length > 0 ? idleItems.length / activeItems.length : 0;
    const idleScore = Math.round((1 - idleRatio) * 15);
    const outfitScore = Math.min(5, outfitCount);
    const score = Math.max(0, Math.min(100, 60 + categoryScore + idleScore + outfitScore));

    return {
      score,
      activeCount: activeItems.length,
      outfitCount,
      idleCount: idleItems.length,
      idleItems,
      categoryDistribution,
      statusDistribution,
    };
  }

  private acceptedCategories(): Set<string> {
    const accepted = new Set(LEGACY_CATEGORIES);
    for (const entry of this.categories.listAcceptedValues()) {
      accepted.add(entry);
    }
    return accepted;
  }

  private validateCategory(value: unknown): string {
    if (typeof value !== 'string') fail('category must be a string');
    const trimmed = value.trim();
    const accepted = this.acceptedCategories();
    if (!accepted.has(trimmed)) {
      fail(`category must be one of ${[...accepted].sort().join(', ')}`);
    }
    return trimmed;
  }

  private generateUniqueSlug(name: string): string {
    const ascii = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const prefix = ascii || 'item';
    let candidate = ascii && !this.wardrobe.findItemBySlug(ascii) ? ascii : `${prefix}-${randomUUID().slice(0, 8)}`;
    while (this.wardrobe.findItemBySlug(candidate)) {
      candidate = `${prefix}-${randomUUID().slice(0, 8)}`;
    }
    return candidate;
  }

  private normalizeVersionPayload(
    payload: Record<string, unknown>,
    previous: Record<string, unknown>,
  ): {
    name: string;
    category: string;
    status: string;
    tags: string[];
    attributes?: unknown;
    assetId: string;
    cutoutAssetId?: string;
    standardizedAssetId?: string;
  } {
    const merged: Record<string, unknown> = { ...previous, ...payload };
    const result: ReturnType<WardrobeService['normalizeVersionPayload']> = {
      name: validateString(merged.name, 'name', 1, 120),
      category: this.validateCategory(merged.category),
      status: validateStatus(merged.status ?? 'draft'),
      tags: validateTags(merged.tags ?? []),
      assetId: validateString(merged.assetId, 'assetId', 1, 200),
    };
    if ('attributes' in merged) result.attributes = cloneJsonSafe(merged.attributes);
    if ('cutoutAssetId' in merged && merged.cutoutAssetId !== null && merged.cutoutAssetId !== undefined) {
      result.cutoutAssetId = validateString(merged.cutoutAssetId, 'cutoutAssetId', 1, 200);
    }
    if ('standardizedAssetId' in merged && merged.standardizedAssetId !== null && merged.standardizedAssetId !== undefined) {
      result.standardizedAssetId = validateString(merged.standardizedAssetId, 'standardizedAssetId', 1, 200);
    }
    return result;
  }

  private toView(item: WardrobeItemRecord, version: WardrobeItemVersionRecord): WardrobeItemView {
    const snapshot = snapshotObject(version, this.acceptedCategories());
    if (version.assetId === null) {
      throw new WardrobeServiceError('DATA_UNAVAILABLE', 'Referenced wardrobe asset is unavailable');
    }
    const cutoutAssetId = typeof snapshot.cutoutAssetId === 'string' && snapshot.cutoutAssetId.trim() !== ''
      ? snapshot.cutoutAssetId
      : null;
    const standardizedAssetId = typeof snapshot.standardizedAssetId === 'string' && snapshot.standardizedAssetId.trim() !== ''
      ? snapshot.standardizedAssetId
      : null;
    const output: WardrobeVersionView = {
      id: version.id,
      version: version.version,
      assetId: version.assetId,
      createdAt: version.createdAt,
      assetContentUrl: `${this.contentBase}/${encodeURIComponent(version.assetId)}/content`,
      ...(cutoutAssetId
        ? {
            cutoutAssetId,
            cutoutContentUrl: `${this.contentBase}/${encodeURIComponent(cutoutAssetId)}/content`,
          }
        : {
            cutoutAssetId: null,
            cutoutContentUrl: null,
          }),
      ...(standardizedAssetId
        ? {
            standardizedAssetId,
            standardizedContentUrl: `${this.contentBase}/${encodeURIComponent(standardizedAssetId)}/content`,
          }
        : {
            standardizedAssetId: null,
            standardizedContentUrl: null,
          }),
    };
    for (const field of ['name', 'category', 'status', 'tags', 'attributes'] as const) {
      if (field in snapshot) output[field] = snapshot[field] as never;
    }
    return {
      id: item.id,
      slug: item.slug,
      status: item.status === 'archived' ? 'archived' : snapshot.status as string,
      favorite: item.favorite,
      wearCount: item.wearCount,
      lastWornAt: item.lastWornAt,
      lastWornDays: computeLastWornDays(item.lastWornAt),
      wearStatus: item.wearStatus,
      season: item.season,
      colorHex: item.colorHex,
      colorName: item.colorName,
      size: item.size,
      material: item.material,
      archivedAt: item.archivedAt,
      createdAt: item.createdAt,
      currentVersion: output,
    };
  }
}

function snapshotObject(version: WardrobeItemVersionRecord, acceptedCategories: Set<string>): Record<string, unknown> {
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
    if (typeof snapshot.category !== 'string' || !acceptedCategories.has(snapshot.category)) {
      fail('Stored wardrobe snapshot has invalid category');
    }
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
