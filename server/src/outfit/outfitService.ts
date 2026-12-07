import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import {
  aggregateOutfitMeta,
  type MetaGarmentInput,
  type OutfitAggregatedMeta,
} from '../wardrobe/garmentMeta.js';
import { WardrobeRepository } from '../wardrobe/wardrobeRepository.js';
import {
  OutfitRepository,
  type OutfitMemberInput,
  type OutfitMemberRecord,
  type OutfitMetadataInput,
  type OutfitRecord,
  type OutfitTryOnMeta,
  type OutfitUpdateInput,
  type OutfitVersionRecord,
} from './outfitRepository.js';

const CREATE_FIELDS = new Set([
  'name', 'members', 'scene', 'season', 'tempRange', 'styleTags', 'notes', 'favorite', 'canonicalAssetId',
]);
const PATCH_FIELDS = new Set([
  'name', 'scene', 'season', 'tempRange', 'styleTags', 'notes', 'favorite', 'canonicalAssetId',
]);
const VERSION_FIELDS = new Set(['members', 'canonicalAssetId']);
const SEASONS = new Set(['春秋', '夏季', '冬季', '四季']);

const DRESS_CATEGORIES = new Set(['连衣裙', 'onepiece']);
const DRESS_SLOTS = new Set(['连衣裙', 'onepiece', 'dress']);
const UPPER_CATEGORIES = new Set(['上衣', 'upper']);
const UPPER_SLOTS = new Set(['上衣', 'upper', 'top']);
const LOWER_CATEGORIES = new Set(['下装', 'lower']);
const LOWER_SLOTS = new Set(['下装', 'lower', 'bottom']);

export type OutfitListFilter = {
  scene?: string;
  tryOnStatus?: 'all' | 'tried' | 'untried';
  q?: string;
};

export type OutfitMemberView = {
  id: string;
  slot: string;
  wardrobeItemId: string;
  wardrobeItemVersionId: string;
  assetContentUrl?: string;
  snapshot: unknown;
  createdAt: string;
};

export type OutfitVersionView = {
  id: string;
  outfitId: string;
  version: number;
  canonicalAssetId: string | null;
  canonicalImageUrl: string | null;
  snapshot: unknown;
  createdAt: string;
  members: OutfitMemberView[];
};

export type OutfitView = {
  id: string;
  name: string;
  scene: string;
  season: string;
  tempRange: string;
  styleTags: string[];
  notes: string;
  favorite: boolean;
  wearCount: number;
  lastWornDate: string | null;
  canonicalAssetId: string | null;
  canonicalImageUrl: string | null;
  collageAssetId: string | null;
  collageImageUrl: string | null;
  synthesizedAssetId: string | null;
  synthesizedImageUrl: string | null;
  aggregatedMeta: OutfitAggregatedMeta;
  tryOnAssetId: string | null;
  tryOnImageUrl: string | null;
  tryOnResultId: string | null;
  tryOnMeta: OutfitTryOnMeta | null;
  createdAt: string;
  updatedAt: string;
  currentVersion: OutfitVersionView;
};

export class OutfitServiceError extends Error {
  public constructor(
    public readonly code:
      | 'VALIDATION_ERROR'
      | 'OUTFIT_NOT_FOUND'
      | 'WARDROBE_VERSION_NOT_FOUND'
      | 'WARDROBE_ARCHIVED'
      | 'OUTFIT_CONFLICT'
      | 'OUTFIT_SLOT_CONFLICT'
      | 'ASSET_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'OutfitServiceError';
  }
}

function fail(message: string): never {
  throw new OutfitServiceError('VALIDATION_ERROR', message);
}

function ensureObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('request body must be an object');
  return value as Record<string, unknown>;
}

function rejectUnknown(value: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`unknown field: ${key}`);
}

function text(value: unknown, field: string, max: number, min = 1): string {
  if (typeof value !== 'string') fail(`${field} must be a string`);
  const result = value.trim();
  if (result.length < min || result.length > max) fail(`${field} must be ${min}-${max} characters after trimming`);
  return result;
}

function validateStyleTags(value: unknown): string[] {
  if (!Array.isArray(value)) fail('styleTags must be an array');
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    const tag = text(entry, 'styleTag', 32);
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  if (tags.length > 20) fail('styleTags must contain at most 20 values');
  return tags;
}

function validateMetadata(body: Record<string, unknown>): OutfitMetadataInput {
  const metadata: OutfitMetadataInput = {};
  if ('scene' in body && body.scene !== undefined) {
    metadata.scene = text(body.scene, 'scene', 40);
  }
  if ('season' in body && body.season !== undefined) {
    if (typeof body.season !== 'string' || !SEASONS.has(body.season)) {
      fail(`season must be one of ${[...SEASONS].join(', ')}`);
    }
    metadata.season = body.season;
  }
  if ('tempRange' in body && body.tempRange !== undefined) {
    metadata.tempRange = text(body.tempRange, 'tempRange', 40);
  }
  if ('styleTags' in body && body.styleTags !== undefined) {
    metadata.styleTags = validateStyleTags(body.styleTags);
  }
  if ('notes' in body && body.notes !== undefined) {
    metadata.notes = text(body.notes, 'notes', 1000, 0);
  }
  if ('favorite' in body && body.favorite !== undefined) {
    if (typeof body.favorite !== 'boolean') fail('favorite must be a boolean');
    metadata.favorite = body.favorite;
  }
  return metadata;
}

function parseMembers(value: unknown, wardrobe: WardrobeRepository): OutfitMemberInput[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) fail('members must contain 1-32 values');
  const slots = new Set<string>();
  const wardrobeVersions = new Set<string>();

  let hasDress = false;
  let hasUpperOrLower = false;

  const parsed = value.map((entry) => {
    const member = ensureObject(entry);
    rejectUnknown(member, new Set(['slot', 'wardrobeItemVersionId']));
    const slot = text(member.slot, 'slot', 64);
    if (/[\u0000-\u001f\u007f/\\]/.test(slot)) {
      fail('slot must not contain control characters or slashes');
    }
    if (slots.has(slot)) fail(`duplicate slot: ${slot}`);
    slots.add(slot);
    const wardrobeItemVersionId = text(member.wardrobeItemVersionId, 'wardrobeItemVersionId', 200);
    if (wardrobeVersions.has(wardrobeItemVersionId)) fail(`duplicate wardrobe item version: ${wardrobeItemVersionId}`);
    wardrobeVersions.add(wardrobeItemVersionId);
    const version = wardrobe.findVersionById(wardrobeItemVersionId);
    if (!version) throw new OutfitServiceError('WARDROBE_VERSION_NOT_FOUND', 'Wardrobe item version was not found');
    const item = wardrobe.findItemById(version.wardrobeItemId);
    if (!item) throw new OutfitServiceError('WARDROBE_VERSION_NOT_FOUND', 'Wardrobe item was not found');
    const snapshotObj = typeof version.snapshot === 'object' && version.snapshot !== null
      ? version.snapshot as Record<string, unknown>
      : undefined;
    if (item.status === 'archived' || snapshotObj?.status === 'archived') {
      throw new OutfitServiceError('WARDROBE_ARCHIVED', 'Wardrobe item version is archived');
    }

    const category = typeof snapshotObj?.category === 'string' ? snapshotObj.category.trim() : '';
    const lowerSlot = slot.toLowerCase();
    if (DRESS_CATEGORIES.has(category) || DRESS_SLOTS.has(lowerSlot)) {
      hasDress = true;
    }
    if (
      UPPER_CATEGORIES.has(category) ||
      UPPER_SLOTS.has(lowerSlot) ||
      LOWER_CATEGORIES.has(category) ||
      LOWER_SLOTS.has(lowerSlot)
    ) {
      hasUpperOrLower = true;
    }

    return { slot, wardrobeItemVersionId, snapshot: cloneJson(version.snapshot) };
  });

  if (hasDress && hasUpperOrLower) {
    throw new OutfitServiceError('OUTFIT_SLOT_CONFLICT', '连衣裙与上衣/下装互斥，不可同时加入同一套装');
  }

  return parsed;
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new OutfitServiceError('VALIDATION_ERROR', 'member snapshot must be JSON serializable');
  }
}

export class OutfitService {
  private readonly outfits: OutfitRepository;
  private readonly wardrobe: WardrobeRepository;
  private readonly assets: AssetsRepository;

  public constructor(private readonly database: SqliteDatabase, private readonly contentBase = '/api/assets') {
    this.outfits = new OutfitRepository(database);
    this.wardrobe = new WardrobeRepository(database);
    this.assets = new AssetsRepository(database);
  }

  public list(filter: OutfitListFilter = {}): OutfitView[] {
    let views = this.outfits.list().map((outfit) => this.toView(outfit));

    if (filter.scene && filter.scene.trim() !== '') {
      const needle = filter.scene.trim().toLowerCase();
      views = views.filter((outfit) => outfit.scene.toLowerCase().includes(needle));
    }

    if (filter.tryOnStatus === 'tried') {
      views = views.filter((outfit) => outfit.tryOnAssetId !== null);
    } else if (filter.tryOnStatus === 'untried') {
      views = views.filter((outfit) => outfit.tryOnAssetId === null);
    }

    if (filter.q && filter.q.trim() !== '') {
      const matchedIds = this.outfits.searchOutfitIds(filter.q);
      views = views.filter((outfit) => matchedIds.has(outfit.id));
    }

    return views;
  }

  public find(id: string): OutfitView | undefined {
    const outfit = this.outfits.findById(id);
    return outfit ? this.toView(outfit) : undefined;
  }

  public create(input: unknown): OutfitView {
    const body = ensureObject(input);
    rejectUnknown(body, CREATE_FIELDS);
    const name = text(body.name, 'name', 120);
    const members = parseMembers(body.members, this.wardrobe);
    const metadata = validateMetadata(body);
    const canonicalAssetId = this.validateCanonicalAssetId(body.canonicalAssetId);

    try {
      const created = this.outfits.createWithVersion(name, members, undefined, metadata, canonicalAssetId ?? null);
      const view = this.toView(created.outfit);
      if (metadata.tempRange === undefined && view.aggregatedMeta.tempRange) {
        const updated = this.outfits.update(view.id, { tempRange: view.aggregatedMeta.tempRange });
        if (updated) return this.toView(updated);
      }
      return view;
    } catch (error) {
      if (isUniqueConstraint(error)) throw new OutfitServiceError('OUTFIT_CONFLICT', 'An outfit with this name already exists');
      throw error;
    }
  }

  public update(id: string, input: unknown): OutfitView {
    const existing = this.outfits.findById(id);
    if (!existing) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    const body = ensureObject(input);
    rejectUnknown(body, PATCH_FIELDS);
    if (Object.keys(body).length === 0) fail('update payload must not be empty');

    const patch: OutfitUpdateInput = validateMetadata(body);
    if ('name' in body && body.name !== undefined) {
      patch.name = text(body.name, 'name', 120);
    }
    if ('canonicalAssetId' in body) {
      patch.canonicalAssetId = this.validateCanonicalAssetId(body.canonicalAssetId) ?? null;
    }

    const updated = this.outfits.update(id, patch);
    if (!updated) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    return this.toView(updated);
  }

  public createVersion(id: string, input: unknown): OutfitView {
    const outfit = this.outfits.findById(id);
    if (!outfit) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    const body = ensureObject(input);
    rejectUnknown(body, VERSION_FIELDS);
    const members = parseMembers(body.members, this.wardrobe);
    const canonicalAssetId = this.validateCanonicalAssetId(body.canonicalAssetId);
    try {
      this.outfits.createVersion(id, members, undefined, canonicalAssetId ?? null);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new OutfitServiceError('OUTFIT_CONFLICT', 'Outfit version conflicts with an existing member');
      throw error;
    }
    return this.toView(this.outfits.findById(id) ?? outfit);
  }

  public remove(id: string): void {
    const deleted = this.outfits.softDelete(id);
    if (!deleted) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
  }

  public listVersions(id: string): OutfitVersionView[] {
    if (!this.outfits.findById(id)) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    return this.outfits.listVersions(id).map((version) => this.versionView(version));
  }

  private validateCanonicalAssetId(value: unknown): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const assetId = text(value, 'canonicalAssetId', 200);
    if (!this.assets.findById(assetId)) {
      throw new OutfitServiceError('ASSET_NOT_FOUND', 'Referenced canonical asset was not found');
    }
    return assetId;
  }

  private assetUrl(assetId: string | null): string | null {
    return assetId ? `${this.contentBase}/${encodeURIComponent(assetId)}/content` : null;
  }

  private hydrateMembersForMeta(members: OutfitMemberView[]): MetaGarmentInput[] {
    return members.map((m) => {
      const snap =
        typeof m.snapshot === 'object' && m.snapshot !== null
          ? (m.snapshot as Record<string, unknown>)
          : undefined;
      const item = m.wardrobeItemId ? this.wardrobe.findItemById(m.wardrobeItemId) : undefined;
      return {
        id: m.wardrobeItemId,
        name: typeof snap?.name === 'string' ? snap.name : m.slot,
        category: typeof snap?.category === 'string' ? snap.category : m.slot,
        season: item?.season ?? '四季',
        colorHex: item?.colorHex ?? '',
        colorName: item?.colorName ?? '',
        material: item?.material ?? '',
        tags: Array.isArray(snap?.tags)
          ? snap.tags.filter((t): t is string => typeof t === 'string')
          : [],
        attributes: snap?.attributes,
      };
    });
  }

  private toView(outfit: OutfitRecord): OutfitView {
    const version = this.outfits.findCurrentVersion(outfit.id);
    if (!version) throw new OutfitServiceError('OUTFIT_NOT_FOUND', 'Outfit has no version');
    const currentVersion = this.versionView(version);
    const vSnap =
      typeof currentVersion.snapshot === 'object' && currentVersion.snapshot !== null
        ? (currentVersion.snapshot as Record<string, unknown>)
        : undefined;
    const synthesizedAssetId =
      typeof vSnap?.synthesizedAssetId === 'string' && vSnap.synthesizedAssetId.trim() !== ''
        ? vSnap.synthesizedAssetId
        : null;
    const collageAssetId =
      typeof vSnap?.collageAssetId === 'string' && vSnap.collageAssetId.trim() !== ''
        ? vSnap.collageAssetId
        : synthesizedAssetId
          ? null
          : currentVersion.canonicalAssetId;
    const aggregatedMeta = aggregateOutfitMeta(this.hydrateMembersForMeta(currentVersion.members), {
      scene: outfit.scene,
    });

    return {
      id: outfit.id,
      name: outfit.name,
      scene: outfit.scene,
      season: outfit.season,
      tempRange: outfit.tempRange,
      styleTags: outfit.styleTags,
      notes: outfit.notes,
      favorite: outfit.favorite,
      wearCount: outfit.wearCount,
      lastWornDate: outfit.lastWornDate,
      canonicalAssetId: currentVersion.canonicalAssetId,
      canonicalImageUrl: currentVersion.canonicalImageUrl,
      collageAssetId,
      collageImageUrl: this.assetUrl(collageAssetId),
      synthesizedAssetId,
      synthesizedImageUrl: this.assetUrl(synthesizedAssetId),
      aggregatedMeta,
      tryOnAssetId: outfit.tryOnAssetId,
      tryOnImageUrl: this.assetUrl(outfit.tryOnAssetId),
      tryOnResultId: outfit.tryOnResultId,
      tryOnMeta: outfit.tryOnMeta,
      createdAt: outfit.createdAt,
      updatedAt: outfit.updatedAt,
      currentVersion,
    };
  }

  private versionView(version: OutfitVersionRecord): OutfitVersionView {
    return {
      id: version.id,
      outfitId: version.outfitId,
      version: version.version,
      canonicalAssetId: version.canonicalAssetId,
      canonicalImageUrl: this.assetUrl(version.canonicalAssetId),
      snapshot: version.snapshot,
      createdAt: version.createdAt,
      members: this.outfits.listMembers(version.id).map((member) => this.memberView(member)),
    };
  }

  private memberView(member: OutfitMemberRecord): OutfitMemberView {
    const snapshotObj = typeof member.snapshot === 'object' && member.snapshot !== null
      ? member.snapshot as Record<string, unknown>
      : undefined;
    const assetId = typeof snapshotObj?.assetId === 'string' && snapshotObj.assetId.trim() !== ''
      ? snapshotObj.assetId
      : member.assetId;
    return {
      id: member.id,
      slot: member.slot,
      wardrobeItemId: member.wardrobeItemId,
      wardrobeItemVersionId: member.wardrobeItemVersionId,
      ...(assetId ? { assetContentUrl: `${this.contentBase}/${encodeURIComponent(assetId)}/content` } : {}),
      snapshot: member.snapshot,
      createdAt: member.createdAt,
    };
  }
}

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/.test(error.message);
}
