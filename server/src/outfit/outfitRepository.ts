import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { assertUtcIso, utcNow } from '../db/database.js';
import { buildFtsMatchQuery, escapeSqlLike, sanitizeFtsTokens } from '../wardrobe/wardrobeRepository.js';

export type OutfitTryOnMeta = {
  portrait: string;
  pose: string;
  quality: string;
  seed: string;
  generatedAt: string;
};

export type OutfitMetadataInput = {
  scene?: string;
  season?: string;
  tempRange?: string;
  styleTags?: string[];
  notes?: string;
  favorite?: boolean;
};

export type OutfitUpdateInput = OutfitMetadataInput & {
  name?: string;
  canonicalAssetId?: string | null;
};

export type OutfitRecord = {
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
  tryOnAssetId: string | null;
  tryOnResultId: string | null;
  tryOnMeta: OutfitTryOnMeta | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type OutfitVersionRecord = {
  id: string;
  outfitId: string;
  version: number;
  canonicalAssetId: string | null;
  snapshot: unknown;
  createdAt: string;
};

export type OutfitMemberRecord = {
  id: string;
  outfitVersionId: string;
  wardrobeItemId: string;
  wardrobeItemVersionId: string;
  assetId: string | null;
  slot: string;
  snapshot: unknown;
  createdAt: string;
};

type OutfitRow = {
  id: string;
  name: string;
  scene: string;
  season: string;
  temp_range: string;
  style_tags_json: string;
  notes: string;
  favorite: number;
  wear_count: number;
  last_worn_date: string | null;
  try_on_asset_id: string | null;
  try_on_result_id: string | null;
  try_on_meta_json: string | null;
  created_at: string;
  updated_at: string | null;
  deleted_at: string | null;
};

type VersionRow = {
  id: string;
  outfit_id: string;
  version: number;
  canonical_asset_id: string | null;
  snapshot_json: string;
  created_at: string;
};

type MemberRow = {
  id: string;
  outfit_version_id: string;
  wardrobe_item_id: string;
  wardrobe_item_version_id: string;
  asset_id: string | null;
  slot: string;
  snapshot_json: string;
  created_at: string;
};

function parseSnapshot(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Stored outfit snapshot is invalid');
  }
}

function parseStyleTags(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function parseTryOnMeta(value: string | null): OutfitTryOnMeta | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as OutfitTryOnMeta;
    }
    return null;
  } catch {
    return null;
  }
}

function toOutfit(row: OutfitRow): OutfitRecord {
  return {
    id: row.id,
    name: row.name,
    scene: row.scene,
    season: row.season,
    tempRange: row.temp_range,
    styleTags: parseStyleTags(row.style_tags_json),
    notes: row.notes,
    favorite: row.favorite === 1,
    wearCount: row.wear_count,
    lastWornDate: row.last_worn_date,
    tryOnAssetId: row.try_on_asset_id,
    tryOnResultId: row.try_on_result_id,
    tryOnMeta: parseTryOnMeta(row.try_on_meta_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
    deletedAt: row.deleted_at,
  };
}

function toVersion(row: VersionRow): OutfitVersionRecord {
  return {
    id: row.id,
    outfitId: row.outfit_id,
    version: row.version,
    canonicalAssetId: row.canonical_asset_id,
    snapshot: parseSnapshot(row.snapshot_json),
    createdAt: row.created_at,
  };
}

function toMember(row: MemberRow): OutfitMemberRecord {
  return {
    id: row.id,
    outfitVersionId: row.outfit_version_id,
    wardrobeItemId: row.wardrobe_item_id,
    wardrobeItemVersionId: row.wardrobe_item_version_id,
    assetId: row.asset_id,
    slot: row.slot,
    snapshot: parseSnapshot(row.snapshot_json),
    createdAt: row.created_at,
  };
}

export type OutfitMemberInput = {
  wardrobeItemVersionId: string;
  slot: string;
  snapshot: unknown;
};

const OUTFIT_COLUMNS = `
  id, name, scene, season, temp_range, style_tags_json, notes, favorite,
  wear_count, last_worn_date, try_on_asset_id, try_on_result_id, try_on_meta_json,
  created_at, updated_at, deleted_at
`;

export class OutfitRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public createWithVersion(
    name: string,
    members: OutfitMemberInput[],
    createdAt = utcNow(),
    metadata: OutfitMetadataInput = {},
    canonicalAssetId: string | null = null,
  ): { outfit: OutfitRecord; version: OutfitVersionRecord } {
    assertUtcIso(createdAt, 'createdAt');
    const ids = this.database.transaction(() => {
      const outfitId = randomUUID();
      const versionId = randomUUID();
      const snapshotJson = JSON.stringify({ name, members });
      if (snapshotJson === undefined) throw new Error('Outfit snapshot must be JSON serializable');
      const styleTagsJson = JSON.stringify(metadata.styleTags ?? []);
      this.database
        .prepare(
          `INSERT INTO outfits (
             id, name, scene, season, temp_range, style_tags_json, notes, favorite, created_at, updated_at
           ) VALUES (
             @id, @name, @scene, @season, @tempRange, @styleTagsJson, @notes, @favorite, @createdAt, @updatedAt
           )`,
        )
        .run({
          id: outfitId,
          name,
          scene: metadata.scene ?? '日常通勤',
          season: metadata.season ?? '春秋',
          tempRange: metadata.tempRange ?? '18°C – 24°C',
          styleTagsJson,
          notes: metadata.notes ?? '',
          favorite: metadata.favorite ? 1 : 0,
          createdAt,
          updatedAt: createdAt,
        });
      this.database
        .prepare(
          `INSERT INTO outfit_versions (id, outfit_id, version, canonical_asset_id, snapshot_json, created_at)
           VALUES (?, ?, 1, ?, ?, ?)`,
        )
        .run(versionId, outfitId, canonicalAssetId, snapshotJson, createdAt);
      this.insertMembers(versionId, members, createdAt);
      this.syncSearchFtsInTx(outfitId);
      return { outfitId, versionId };
    })();
    const outfit = this.findById(ids.outfitId);
    const version = this.findVersionById(ids.versionId);
    if (!outfit || !version) throw new Error('Created outfit or version could not be loaded');
    return { outfit, version };
  }

  public createVersion(
    outfitId: string,
    members: OutfitMemberInput[],
    createdAt = utcNow(),
    canonicalAssetId: string | null = null,
  ): OutfitVersionRecord {
    assertUtcIso(createdAt, 'createdAt');
    const id = this.database.transaction(() => {
      const next = this.database
        .prepare('SELECT COALESCE(MAX(version), 0) + 1 AS version FROM outfit_versions WHERE outfit_id = ?')
        .get(outfitId) as { version: number };
      const versionId = randomUUID();
      const snapshotJson = JSON.stringify({ members });
      if (snapshotJson === undefined) throw new Error('Outfit snapshot must be JSON serializable');
      this.database
        .prepare(
          `INSERT INTO outfit_versions (id, outfit_id, version, canonical_asset_id, snapshot_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(versionId, outfitId, next.version, canonicalAssetId, snapshotJson, createdAt);
      this.insertMembers(versionId, members, createdAt);
      this.database.prepare('UPDATE outfits SET updated_at = ? WHERE id = ?').run(createdAt, outfitId);
      this.syncSearchFtsInTx(outfitId);
      return versionId;
    })();
    const version = this.findVersionById(id);
    if (!version) throw new Error('Created outfit version could not be loaded');
    return version;
  }

  public update(id: string, patch: OutfitUpdateInput, updatedAt = utcNow()): OutfitRecord | undefined {
    assertUtcIso(updatedAt, 'updatedAt');
    const existing = this.findById(id);
    if (!existing) return undefined;

    const sets: string[] = ['updated_at = @updatedAt'];
    const params: Record<string, unknown> = { id, updatedAt };
    if (patch.name !== undefined) {
      sets.push('name = @name');
      params.name = patch.name;
    }
    if (patch.scene !== undefined) {
      sets.push('scene = @scene');
      params.scene = patch.scene;
    }
    if (patch.season !== undefined) {
      sets.push('season = @season');
      params.season = patch.season;
    }
    if (patch.tempRange !== undefined) {
      sets.push('temp_range = @tempRange');
      params.tempRange = patch.tempRange;
    }
    if (patch.styleTags !== undefined) {
      sets.push('style_tags_json = @styleTagsJson');
      params.styleTagsJson = JSON.stringify(patch.styleTags);
    }
    if (patch.notes !== undefined) {
      sets.push('notes = @notes');
      params.notes = patch.notes;
    }
    if (patch.favorite !== undefined) {
      sets.push('favorite = @favorite');
      params.favorite = patch.favorite ? 1 : 0;
    }

    this.database.transaction(() => {
      this.database.prepare(`UPDATE outfits SET ${sets.join(', ')} WHERE id = @id AND deleted_at IS NULL`).run(params);
      if (patch.canonicalAssetId !== undefined) {
        const current = this.findCurrentVersion(id);
        if (current) {
          this.database
            .prepare('UPDATE outfit_versions SET canonical_asset_id = ? WHERE id = ?')
            .run(patch.canonicalAssetId, current.id);
        }
      }
      this.syncSearchFtsInTx(id);
    })();

    return this.findById(id);
  }

  public softDelete(id: string, deletedAt = utcNow()): boolean {
    assertUtcIso(deletedAt, 'deletedAt');
    return this.database.transaction(() => {
      const result = this.database
        .prepare('UPDATE outfits SET deleted_at = @deletedAt, updated_at = @deletedAt WHERE id = @id AND deleted_at IS NULL')
        .run({ id, deletedAt });
      if (result.changes === 0) return false;
      this.database.prepare('DELETE FROM outfit_search_fts WHERE outfit_id = ?').run(id);
      return true;
    })();
  }

  private insertMembers(versionId: string, members: OutfitMemberInput[], createdAt: string): void {
    for (const member of members) {
      const snapshotJson = JSON.stringify(member.snapshot);
      if (snapshotJson === undefined) throw new Error('Outfit member snapshot must be JSON serializable');
      this.database
        .prepare(
          `INSERT INTO outfit_version_members
            (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(randomUUID(), versionId, member.wardrobeItemVersionId, member.slot, snapshotJson, createdAt);
    }
  }

  public findById(id: string): OutfitRecord | undefined {
    const row = this.database
      .prepare(`SELECT ${OUTFIT_COLUMNS} FROM outfits WHERE id = ? AND deleted_at IS NULL`)
      .get(id) as OutfitRow | undefined;
    return row ? toOutfit(row) : undefined;
  }

  public list(): OutfitRecord[] {
    const rows = this.database
      .prepare(`SELECT ${OUTFIT_COLUMNS} FROM outfits WHERE deleted_at IS NULL ORDER BY created_at, id`)
      .all() as OutfitRow[];
    return rows.map(toOutfit);
  }

  public findCurrentVersion(outfitId: string): OutfitVersionRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM outfit_versions WHERE outfit_id = ? ORDER BY version DESC LIMIT 1')
      .get(outfitId) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public findVersionById(id: string): OutfitVersionRecord | undefined {
    const row = this.database.prepare('SELECT * FROM outfit_versions WHERE id = ?').get(id) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public listVersions(outfitId: string): OutfitVersionRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM outfit_versions WHERE outfit_id = ? ORDER BY version')
      .all(outfitId) as VersionRow[];
    return rows.map(toVersion);
  }

  public listMembers(versionId: string): OutfitMemberRecord[] {
    const rows = this.database
      .prepare(
        `SELECT ovm.id, ovm.outfit_version_id, wiv.wardrobe_item_id, ovm.wardrobe_item_version_id,
                wiv.asset_id, ovm.slot, ovm.snapshot_json, ovm.created_at
         FROM outfit_version_members ovm
         JOIN wardrobe_item_versions wiv ON wiv.id = ovm.wardrobe_item_version_id
         WHERE ovm.outfit_version_id = ?
         ORDER BY ovm.slot, ovm.id`,
      )
      .all(versionId) as MemberRow[];
    return rows.map(toMember);
  }

  public searchOutfitIds(query: string): Set<string> {
    const trimmed = query.trim();
    if (!trimmed) return new Set();
    const matched = new Set<string>();
    const tokens = sanitizeFtsTokens(trimmed);
    const ftsQuery = buildFtsMatchQuery(tokens);

    if (ftsQuery) {
      try {
        const rows = this.database
          .prepare('SELECT outfit_id FROM outfit_search_fts WHERE outfit_search_fts MATCH ?')
          .all(ftsQuery) as Array<{ outfit_id: string }>;
        for (const row of rows) matched.add(row.outfit_id);
      } catch {
        // Fallback to LIKE only if FTS5 rejects an edge token
      }
    }

    const likePattern = `%${escapeSqlLike(trimmed)}%`;
    const likeRows = this.database
      .prepare(
        `SELECT o.id
         FROM outfits o
         JOIN outfit_versions ov
           ON ov.outfit_id = o.id
          AND ov.version = (SELECT MAX(ov2.version) FROM outfit_versions ov2 WHERE ov2.outfit_id = o.id)
         WHERE o.deleted_at IS NULL
           AND (
             o.name LIKE @pattern ESCAPE '\\'
             OR o.scene LIKE @pattern ESCAPE '\\'
             OR o.temp_range LIKE @pattern ESCAPE '\\'
             OR o.notes LIKE @pattern ESCAPE '\\'
             OR COALESCE((SELECT group_concat(value, ' ') FROM json_each(o.style_tags_json)), '') LIKE @pattern ESCAPE '\\'
             OR COALESCE((
               SELECT group_concat(COALESCE(json_extract(ovm.snapshot_json, '$.name'), ''), ' ')
               FROM outfit_version_members ovm
               WHERE ovm.outfit_version_id = ov.id
             ), '') LIKE @pattern ESCAPE '\\'
           )`,
      )
      .all({ pattern: likePattern }) as Array<{ id: string }>;
    for (const row of likeRows) matched.add(row.id);

    return matched;
  }

  private syncSearchFtsInTx(outfitId: string): void {
    this.database.prepare('DELETE FROM outfit_search_fts WHERE outfit_id = ?').run(outfitId);
    this.database
      .prepare(
        `INSERT INTO outfit_search_fts (outfit_id, name, scene, temp_range, style_tags_text, notes, member_text)
         SELECT
           o.id,
           o.name,
           o.scene,
           o.temp_range,
           COALESCE((SELECT group_concat(value, ' ') FROM json_each(o.style_tags_json)), ''),
           o.notes,
           COALESCE((
             SELECT group_concat(COALESCE(json_extract(ovm.snapshot_json, '$.name'), ''), ' ')
             FROM outfit_version_members ovm
             WHERE ovm.outfit_version_id = ov.id
           ), '')
         FROM outfits o
         JOIN outfit_versions ov
           ON ov.outfit_id = o.id
          AND ov.version = (SELECT MAX(ov2.version) FROM outfit_versions ov2 WHERE ov2.outfit_id = o.id)
         WHERE o.id = ? AND o.deleted_at IS NULL`,
      )
      .run(outfitId);
  }
}
