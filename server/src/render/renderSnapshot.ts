import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository, type AssetMetadataRecord, type AssetRecord } from '../db/repositories/assetsRepository.js';
import { RenderTasksRepository, type RenderRecipeRecord } from '../db/repositories/renderTasksRepository.js';
import {
  WardrobeRepository,
  type WardrobeItemRecord,
  type WardrobeItemVersionRecord,
} from '../wardrobe/wardrobeRepository.js';

export type RenderSnapshotRequest = {
  recipeId: string;
  recipeVersion: number;
  assetId?: string;
  wardrobeItemVersionId?: string;
  outfitVersionId?: string;
  wardrobeAssetId?: string;
  poseAssetId?: string;
  poseVariant?: 'original' | 'depth';
  prompt?: string;
  seed?: number;
};

type SnapshotParameters = {
  prompt?: string;
  seed?: number;
};

type AssetSnapshot = {
  record: AssetRecord;
  metadata: Array<{
    record: AssetMetadataRecord;
    data: unknown;
  }>;
};

type WardrobeSnapshot = {
  item: WardrobeItemRecord;
  version: WardrobeItemVersionRecord;
  asset: AssetSnapshot;
};

type OutfitMemberSnapshot = {
  slot: string;
  snapshot: unknown;
  wardrobe: WardrobeSnapshot;
};

type OutfitRecord = {
  id: string;
  name: string;
  version: number;
  canonicalAssetId: string | null;
  snapshot: unknown;
  createdAt: string;
};

type OutfitSnapshot = {
  record: OutfitRecord;
  canonicalAsset?: AssetSnapshot;
  members: OutfitMemberSnapshot[];
};

export type RenderSnapshot = {
  recipe: RenderRecipeRecord;
  parameters: SnapshotParameters;
  asset?: AssetSnapshot;
  pose?: AssetSnapshot;
  wardrobe?: WardrobeSnapshot;
  wardrobeAsset?: AssetSnapshot;
  outfit?: OutfitSnapshot;
};

export type BusinessRenderSnapshot = RenderSnapshot & {
  portrait: AssetSnapshot;
  wardrobeAsset: AssetSnapshot;
  pose: AssetSnapshot;
  poseVariant: 'original' | 'depth';
};

export class RenderSnapshotError extends Error {
  public constructor(
    public readonly code:
      | 'INVALID_INPUT'
      | 'UNSUPPORTED_INPUT'
      | 'RECIPE_NOT_FOUND'
      | 'RECIPE_VERSION_MISMATCH'
      | 'SOURCE_REFERENCE_REQUIRED'
      | 'PORTRAIT_REFERENCE_REQUIRED'
      | 'WARDROBE_REFERENCE_REQUIRED'
      | 'POSE_REFERENCE_REQUIRED'
      | 'ASSET_NOT_FOUND'
      | 'ASSET_METADATA_INVALID'
      | 'WARDROBE_VERSION_NOT_FOUND'
      | 'WARDROBE_ARCHIVED'
      | 'WARDROBE_ASSET_NOT_FOUND'
      | 'OUTFIT_VERSION_NOT_FOUND'
      | 'OUTFIT_MEMBER_INVALID'
      | 'OUTFIT_MEMBER_ARCHIVED'
      | 'PREPROCESS_NOT_READY',
    message: string,
  ) {
    super(message);
    this.name = 'RenderSnapshotError';
  }
}

type AssetMetadataRow = {
  id: string;
  asset_id: string;
  version: number;
  data_json: string;
  source: string;
  confirmation: string | null;
  confirmed_at: string | null;
  created_at: string;
};

type OutfitRow = {
  id: string;
  name: string;
  version: number;
  canonical_asset_id: string | null;
  snapshot_json: string;
  created_at: string;
};

type OutfitMemberRow = {
  slot: string;
  snapshot_json: string;
  wardrobe_item_version_id: string;
};

const INPUT_FIELDS = new Set([
  'recipeId',
  'recipeVersion',
  'assetId',
  'wardrobeItemVersionId',
  'outfitVersionId',
  'wardrobeAssetId',
  'poseAssetId',
  'poseVariant',
  'prompt',
  'seed',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new RenderSnapshotError('INVALID_INPUT', 'Render snapshot values must be JSON serializable');
  }
}

function freezeDeep<T>(value: T, seen = new Set<object>()): T {
  if (value !== null && typeof value === 'object' && !seen.has(value as object)) {
    seen.add(value as object);
    for (const child of Object.values(value as Record<string, unknown>)) freezeDeep(child, seen);
    Object.freeze(value);
  }
  return value;
}

function parseJson(value: string, code: RenderSnapshotError['code'], message: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new RenderSnapshotError(code, message);
  }
}

function requiredId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RenderSnapshotError('INVALID_INPUT', `${field} must be a non-empty string`);
  }
  return value;
}

function metadataRecord(row: AssetMetadataRow): AssetMetadataRecord {
  return {
    id: row.id,
    assetId: row.asset_id,
    version: row.version,
    dataJson: row.data_json,
    source: row.source,
    confirmation: row.confirmation,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
  };
}

function outfitRecord(row: OutfitRow): OutfitRecord {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    canonicalAssetId: row.canonical_asset_id ?? null,
    snapshot: parseJson(row.snapshot_json, 'OUTFIT_MEMBER_INVALID', 'Stored outfit snapshot is invalid'),
    createdAt: row.created_at,
  };
}

export class RenderSnapshotResolver {
  private readonly assets: AssetsRepository;
  private readonly render: RenderTasksRepository;
  private readonly wardrobe: WardrobeRepository;

  public constructor(private readonly database: SqliteDatabase) {
    this.assets = new AssetsRepository(database);
    this.render = new RenderTasksRepository(database);
    this.wardrobe = new WardrobeRepository(database);
  }

  public resolve(input: RenderSnapshotRequest): Readonly<RenderSnapshot> {
    this.validateInput(input);
    const recipeId = requiredId(input.recipeId, 'recipeId');
    const recipe = this.render.findRecipeById(recipeId);
    if (!recipe) throw new RenderSnapshotError('RECIPE_NOT_FOUND', `Render recipe ${recipeId} was not found`);
    if (recipe.version !== input.recipeVersion) {
      throw new RenderSnapshotError('RECIPE_VERSION_MISMATCH', `Render recipe ${recipeId} is version ${recipe.version}`);
    }

    const hasSource =
      input.assetId !== undefined ||
      input.wardrobeItemVersionId !== undefined ||
      input.outfitVersionId !== undefined ||
      input.wardrobeAssetId !== undefined ||
      input.poseAssetId !== undefined;
    if (!hasSource) throw new RenderSnapshotError('SOURCE_REFERENCE_REQUIRED', 'At least one persisted render source reference is required');

    const snapshot: RenderSnapshot = {
      recipe: cloneJson(recipe),
      parameters: {
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.seed === undefined ? {} : { seed: input.seed }),
      },
    };
    if (input.assetId !== undefined) snapshot.asset = this.resolveAsset(input.assetId);
    if (input.poseAssetId !== undefined) snapshot.pose = this.resolveAsset(input.poseAssetId);
    if (input.wardrobeItemVersionId !== undefined) snapshot.wardrobe = this.resolveWardrobe(input.wardrobeItemVersionId);
    if (input.wardrobeAssetId !== undefined) snapshot.wardrobeAsset = this.resolveAsset(input.wardrobeAssetId);
    if (input.outfitVersionId !== undefined) snapshot.outfit = this.resolveOutfit(input.outfitVersionId);
    return freezeDeep(cloneJson(snapshot));
  }

  public resolveBusiness(input: RenderSnapshotRequest): Readonly<BusinessRenderSnapshot> {
    this.validateInput(input);
    if (input.assetId === undefined) throw new RenderSnapshotError('PORTRAIT_REFERENCE_REQUIRED', 'assetId is required for the portrait reference');
    if (input.poseAssetId === undefined) throw new RenderSnapshotError('POSE_REFERENCE_REQUIRED', 'poseAssetId is required for the pose reference');
    const targetCount = [input.wardrobeItemVersionId, input.outfitVersionId, input.wardrobeAssetId].filter((v) => v !== undefined).length;
    if (targetCount !== 1) {
      throw new RenderSnapshotError('WARDROBE_REFERENCE_REQUIRED', 'Exactly one wardrobeItemVersionId, outfitVersionId, or wardrobeAssetId is required');
    }
    const snapshot = this.resolve(input);
    let wardrobeAsset: AssetSnapshot | undefined = snapshot.wardrobe?.asset ?? snapshot.wardrobeAsset;
    if (!wardrobeAsset && snapshot.outfit) {
      if (snapshot.outfit.canonicalAsset) {
        wardrobeAsset = snapshot.outfit.canonicalAsset;
      } else if (snapshot.outfit.members.length === 0) {
        throw new RenderSnapshotError('OUTFIT_MEMBER_INVALID', 'The persisted outfit has no wardrobe member');
      } else if (snapshot.outfit.members.length === 1) {
        wardrobeAsset = snapshot.outfit.members[0]?.wardrobe.asset;
      } else {
        throw new RenderSnapshotError(
          'PREPROCESS_NOT_READY',
          'A multi-member outfit requires a canonical outfit reference before rendering',
        );
      }
    }
    if (!wardrobeAsset) throw new RenderSnapshotError('OUTFIT_MEMBER_INVALID', 'The persisted outfit has no wardrobe member');
    if (!snapshot.asset || !snapshot.pose) throw new RenderSnapshotError('INVALID_INPUT', 'Business asset references could not be resolved');
    return freezeDeep(cloneJson({
      ...snapshot,
      portrait: snapshot.asset,
      wardrobeAsset,
      pose: snapshot.pose,
      poseVariant: input.poseVariant ?? 'original',
    }));
  }

  private validateInput(input: RenderSnapshotRequest): void {
    if (!isRecord(input)) throw new RenderSnapshotError('INVALID_INPUT', 'Render snapshot input must be an object');
    for (const key of Object.keys(input)) {
      if (!INPUT_FIELDS.has(key)) throw new RenderSnapshotError('UNSUPPORTED_INPUT', `Unsupported render snapshot input: ${key}`);
    }
    requiredId(input.recipeId, 'recipeId');
    if (!Number.isInteger(input.recipeVersion) || input.recipeVersion <= 0) {
      throw new RenderSnapshotError('INVALID_INPUT', 'recipeVersion must be a positive integer');
    }
    for (const [value, field] of [
      [input.assetId, 'assetId'],
      [input.wardrobeItemVersionId, 'wardrobeItemVersionId'],
      [input.outfitVersionId, 'outfitVersionId'],
      [input.wardrobeAssetId, 'wardrobeAssetId'],
      [input.poseAssetId, 'poseAssetId'],
    ] as const) {
      if (value !== undefined) requiredId(value, field);
    }
    if (input.prompt !== undefined && (typeof input.prompt !== 'string' || input.prompt.length > 32_000)) {
      throw new RenderSnapshotError('INVALID_INPUT', 'prompt must be a string of at most 32000 characters');
    }
    if (input.seed !== undefined && (!Number.isSafeInteger(input.seed) || input.seed < 0)) {
      throw new RenderSnapshotError('INVALID_INPUT', 'seed must be a non-negative safe integer');
    }
    if (input.poseVariant !== undefined && input.poseVariant !== 'original' && input.poseVariant !== 'depth') {
      throw new RenderSnapshotError('INVALID_INPUT', 'poseVariant must be original or depth');
    }
  }

  private resolveAsset(assetId: string): AssetSnapshot {
    const record = this.assets.findById(requiredId(assetId, 'assetId'));
    if (!record) throw new RenderSnapshotError('ASSET_NOT_FOUND', `Asset ${assetId} was not found`);
    if (record.metadataStatus === 'failed') throw new RenderSnapshotError('ASSET_METADATA_INVALID', `Asset ${assetId} has invalid metadata`);
    const rows = this.database.prepare('SELECT * FROM asset_metadata WHERE asset_id = ? ORDER BY version').all(assetId) as AssetMetadataRow[];
    const metadata = rows.map((row) => {
      const metadataRecordValue = metadataRecord(row);
      return {
        record: metadataRecordValue,
        data: parseJson(row.data_json, 'ASSET_METADATA_INVALID', `Asset metadata ${row.id} is invalid`),
      };
    });
    return { record, metadata };
  }

  private resolveWardrobe(versionId: string): WardrobeSnapshot {
    const version = this.wardrobe.findVersionById(requiredId(versionId, 'wardrobeItemVersionId'));
    if (!version) throw new RenderSnapshotError('WARDROBE_VERSION_NOT_FOUND', `Wardrobe item version ${versionId} was not found`);
    const item = this.wardrobe.findItemById(version.wardrobeItemId);
    if (!item) throw new RenderSnapshotError('WARDROBE_VERSION_NOT_FOUND', `Wardrobe item for version ${versionId} was not found`);
    if (item.status === 'archived' || (isRecord(version.snapshot) && version.snapshot.status === 'archived')) {
      throw new RenderSnapshotError('WARDROBE_ARCHIVED', `Wardrobe item version ${versionId} is archived`);
    }
    if (!version.assetId) throw new RenderSnapshotError('WARDROBE_ASSET_NOT_FOUND', `Wardrobe item version ${versionId} has no asset`);
    return { item, version, asset: this.resolveAsset(version.assetId) };
  }

  private resolveOutfit(versionId: string): OutfitSnapshot {
    const row = this.database.prepare(`
      SELECT ov.id, ov.version, ov.canonical_asset_id, ov.snapshot_json, ov.created_at, o.name
        FROM outfit_versions ov
        JOIN outfits o ON o.id = ov.outfit_id
       WHERE ov.id = ?
    `).get(requiredId(versionId, 'outfitVersionId')) as OutfitRow | undefined;
    if (!row) throw new RenderSnapshotError('OUTFIT_VERSION_NOT_FOUND', `Outfit version ${versionId} was not found`);
    const canonicalAsset = row.canonical_asset_id ? this.resolveAsset(row.canonical_asset_id) : undefined;
    const members = this.database.prepare(`
      SELECT slot, snapshot_json, wardrobe_item_version_id
        FROM outfit_version_members
       WHERE outfit_version_id = ?
       ORDER BY slot, id
    `).all(versionId) as OutfitMemberRow[];
    return {
      record: outfitRecord(row),
      ...(canonicalAsset ? { canonicalAsset } : {}),
      members: members.map((member) => ({
        slot: member.slot,
        snapshot: parseJson(member.snapshot_json, 'OUTFIT_MEMBER_INVALID', `Outfit member ${member.slot} is invalid`),
        wardrobe: this.resolveWardrobe(member.wardrobe_item_version_id),
      })),
    };
  }
}
