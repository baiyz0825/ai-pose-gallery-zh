import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { assertUtcIso, utcNow } from '../db/database.js';

export type WardrobeItemStatus = 'active' | 'archived';
export type WardrobeWearStatus = '可穿' | '在洗' | '待熨';
export type WardrobeSeason = '春秋' | '夏季' | '冬季' | '四季';

export type WardrobeItemMetadata = {
  favorite?: boolean;
  wearCount?: number;
  lastWornAt?: string | null;
  wearStatus?: WardrobeWearStatus;
  season?: WardrobeSeason;
  colorHex?: string;
  colorName?: string;
  size?: string;
  material?: string;
};

export type WardrobeItemRecord = {
  id: string;
  slug: string;
  createdAt: string;
  status: WardrobeItemStatus;
  favorite: boolean;
  wearCount: number;
  lastWornAt: string | null;
  wearStatus: WardrobeWearStatus;
  season: WardrobeSeason;
  colorHex: string;
  colorName: string;
  size: string;
  material: string;
  archivedAt: string | null;
};

export type WardrobeItemVersionRecord = {
  id: string;
  wardrobeItemId: string;
  version: number;
  assetId: string | null;
  snapshot: unknown;
  createdAt: string;
};

type ItemRow = {
  id: string;
  slug: string;
  created_at: string;
  status: WardrobeItemStatus;
  favorite: number;
  wear_count: number;
  last_worn_at: string | null;
  wear_status: WardrobeWearStatus;
  season: WardrobeSeason;
  color_hex: string;
  color_name: string;
  size: string;
  material: string;
  archived_at: string | null;
};

type VersionRow = {
  id: string;
  wardrobe_item_id: string;
  version: number;
  asset_id: string | null;
  snapshot_json: string;
  created_at: string;
};

function parseSnapshot(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Stored wardrobe snapshot is invalid');
  }
}

function toItem(row: ItemRow): WardrobeItemRecord {
  return {
    id: row.id,
    slug: row.slug,
    createdAt: row.created_at,
    status: row.status,
    favorite: row.favorite === 1,
    wearCount: row.wear_count,
    lastWornAt: row.last_worn_at,
    wearStatus: row.wear_status,
    season: row.season,
    colorHex: row.color_hex,
    colorName: row.color_name,
    size: row.size,
    material: row.material,
    archivedAt: row.archived_at,
  };
}

function toVersion(row: VersionRow): WardrobeItemVersionRecord {
  return {
    id: row.id,
    wardrobeItemId: row.wardrobe_item_id,
    version: row.version,
    assetId: row.asset_id,
    snapshot: parseSnapshot(row.snapshot_json),
    createdAt: row.created_at,
  };
}

const ITEM_COLUMNS = `id, slug, status, created_at, favorite, wear_count, last_worn_at, wear_status, season, color_hex, color_name, size, material, archived_at`;

export function sanitizeFtsTokens(query: string): string[] {
  const matches = query.match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  return matches.map((token) => token.trim()).filter((token) => token.length > 0);
}

export function buildFtsMatchQuery(tokens: string[]): string | undefined {
  if (tokens.length === 0) return undefined;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"*`).join(' ');
}

export function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export class WardrobeRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public createItem(slug: string, createdAt = utcNow()): WardrobeItemRecord {
    assertUtcIso(createdAt, 'createdAt');
    const id = randomUUID();
    this.database
      .prepare('INSERT INTO wardrobe_items (id, slug, status, created_at) VALUES (@id, @slug, \'active\', @createdAt)')
      .run({ id, slug, createdAt });
    return this.findItemById(id) as WardrobeItemRecord;
  }

  public createItemWithVersion(
    slug: string,
    assetId: string,
    snapshot: unknown,
    createdAt = utcNow(),
    metadata: WardrobeItemMetadata = {},
  ): { item: WardrobeItemRecord; version: WardrobeItemVersionRecord } {
    assertUtcIso(createdAt, 'createdAt');
    if (metadata.lastWornAt !== undefined && metadata.lastWornAt !== null) {
      assertUtcIso(metadata.lastWornAt, 'lastWornAt');
    }
    const snapshotJson = JSON.stringify(snapshot);
    if (snapshotJson === undefined) throw new Error('Wardrobe snapshot must be JSON serializable');
    const ids = this.database.transaction(() => {
      const itemId = randomUUID();
      const versionId = randomUUID();
      this.database
        .prepare(
          `INSERT INTO wardrobe_items (
             id, slug, status, created_at,
             favorite, wear_count, last_worn_at, wear_status, season,
             color_hex, color_name, size, material
           ) VALUES (
             @id, @slug, 'active', @createdAt,
             @favorite, @wearCount, @lastWornAt, @wearStatus, @season,
             @colorHex, @colorName, @size, @material
           )`,
        )
        .run({
          id: itemId,
          slug,
          createdAt,
          favorite: metadata.favorite ? 1 : 0,
          wearCount: metadata.wearCount ?? 0,
          lastWornAt: metadata.lastWornAt ?? null,
          wearStatus: metadata.wearStatus ?? '可穿',
          season: metadata.season ?? '四季',
          colorHex: metadata.colorHex ?? '#DDD5C7',
          colorName: metadata.colorName ?? '自然中性',
          size: metadata.size ?? 'M',
          material: metadata.material ?? '',
        });
      this.database
        .prepare(`
          INSERT INTO wardrobe_item_versions
            (id, wardrobe_item_id, version, asset_id, snapshot_json, created_at)
          VALUES (@id, @wardrobeItemId, 1, @assetId, @snapshotJson, @createdAt)
        `)
        .run({ id: versionId, wardrobeItemId: itemId, assetId, snapshotJson, createdAt });
      this.syncSearchFtsInTx(itemId);
      return { itemId, versionId };
    })();
    const item = this.findItemById(ids.itemId);
    const version = this.findVersionById(ids.versionId);
    if (!item || !version) throw new Error('Created wardrobe item or version could not be loaded');
    return { item, version };
  }

  public findItemById(id: string): WardrobeItemRecord | undefined {
    const row = this.database
      .prepare(`SELECT ${ITEM_COLUMNS} FROM wardrobe_items WHERE id = ?`)
      .get(id) as ItemRow | undefined;
    return row ? toItem(row) : undefined;
  }

  public findItemBySlug(slug: string): WardrobeItemRecord | undefined {
    const row = this.database
      .prepare(`SELECT ${ITEM_COLUMNS} FROM wardrobe_items WHERE slug = ?`)
      .get(slug) as ItemRow | undefined;
    return row ? toItem(row) : undefined;
  }

  public listItems(includeArchived = false): WardrobeItemRecord[] {
    const rows = this.database
      .prepare(`
        SELECT ${ITEM_COLUMNS}
          FROM wardrobe_items
         ${includeArchived ? '' : "WHERE status = 'active'"}
         ORDER BY created_at, id
      `)
      .all() as ItemRow[];
    return rows.map(toItem);
  }

  public createVersion(
    wardrobeItemId: string,
    assetId: string,
    snapshot: unknown,
    createdAt = utcNow(),
  ): WardrobeItemVersionRecord {
    assertUtcIso(createdAt, 'createdAt');
    const snapshotJson = JSON.stringify(snapshot);
    if (snapshotJson === undefined) throw new Error('Wardrobe snapshot must be JSON serializable');
    const insert = this.database.transaction(() => {
      const next = this.database
        .prepare('SELECT COALESCE(MAX(version), 0) + 1 AS version FROM wardrobe_item_versions WHERE wardrobe_item_id = ?')
        .get(wardrobeItemId) as { version: number };
      const id = randomUUID();
      this.database
        .prepare(`
          INSERT INTO wardrobe_item_versions
            (id, wardrobe_item_id, version, asset_id, snapshot_json, created_at)
          VALUES (@id, @wardrobeItemId, @version, @assetId, @snapshotJson, @createdAt)
        `)
        .run({ id, wardrobeItemId, version: next.version, assetId, snapshotJson, createdAt });
      this.syncSearchFtsInTx(wardrobeItemId);
      return id;
    });
    return this.findVersionById(insert()) as WardrobeItemVersionRecord;
  }

  public updateItemMetadata(id: string, patch: WardrobeItemMetadata): WardrobeItemRecord | undefined {
    if (patch.lastWornAt !== undefined && patch.lastWornAt !== null) {
      assertUtcIso(patch.lastWornAt, 'lastWornAt');
    }
    const existing = this.findItemById(id);
    if (!existing) return undefined;

    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    if (patch.favorite !== undefined) {
      sets.push('favorite = @favorite');
      params.favorite = patch.favorite ? 1 : 0;
    }
    if (patch.wearCount !== undefined) {
      sets.push('wear_count = @wearCount');
      params.wearCount = patch.wearCount;
    }
    if (patch.lastWornAt !== undefined) {
      sets.push('last_worn_at = @lastWornAt');
      params.lastWornAt = patch.lastWornAt;
    }
    if (patch.wearStatus !== undefined) {
      sets.push('wear_status = @wearStatus');
      params.wearStatus = patch.wearStatus;
    }
    if (patch.season !== undefined) {
      sets.push('season = @season');
      params.season = patch.season;
    }
    if (patch.colorHex !== undefined) {
      sets.push('color_hex = @colorHex');
      params.colorHex = patch.colorHex;
    }
    if (patch.colorName !== undefined) {
      sets.push('color_name = @colorName');
      params.colorName = patch.colorName;
    }
    if (patch.size !== undefined) {
      sets.push('size = @size');
      params.size = patch.size;
    }
    if (patch.material !== undefined) {
      sets.push('material = @material');
      params.material = patch.material;
    }

    this.database.transaction(() => {
      if (sets.length > 0) {
        this.database
          .prepare(`UPDATE wardrobe_items SET ${sets.join(', ')} WHERE id = @id`)
          .run(params);
      }
      this.syncSearchFtsInTx(id);
    })();

    return this.findItemById(id);
  }

  public findVersionById(id: string): WardrobeItemVersionRecord | undefined {
    const row = this.database.prepare('SELECT * FROM wardrobe_item_versions WHERE id = ?').get(id) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public findCurrentVersion(wardrobeItemId: string): WardrobeItemVersionRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM wardrobe_item_versions WHERE wardrobe_item_id = ? ORDER BY version DESC LIMIT 1')
      .get(wardrobeItemId) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public listCurrentVersions(includeArchived = false): Array<{ item: WardrobeItemRecord; version: WardrobeItemVersionRecord }> {
    return this.listItems(includeArchived)
      .map((item) => {
        const version = this.findCurrentVersion(item.id);
        return version ? { item, version } : undefined;
      })
      .filter((value): value is { item: WardrobeItemRecord; version: WardrobeItemVersionRecord } => value !== undefined);
  }

  public listVersions(wardrobeItemId: string): WardrobeItemVersionRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM wardrobe_item_versions WHERE wardrobe_item_id = ? ORDER BY version')
      .all(wardrobeItemId) as VersionRow[];
    return rows.map(toVersion);
  }

  public archiveItem(id: string, updatedAt = utcNow()): WardrobeItemRecord | undefined {
    assertUtcIso(updatedAt, 'updatedAt');
    const item = this.findItemById(id);
    if (!item) return undefined;
    this.database.transaction(() => {
      this.database
        .prepare("UPDATE wardrobe_items SET status = 'archived', archived_at = @updatedAt WHERE id = @id")
        .run({ id, updatedAt });
      this.database.prepare('DELETE FROM wardrobe_search_fts WHERE item_id = ?').run(id);
    })();
    return this.findItemById(id);
  }

  public restoreItem(id: string): WardrobeItemRecord | undefined {
    const item = this.findItemById(id);
    if (!item) return undefined;
    this.database.transaction(() => {
      this.database
        .prepare("UPDATE wardrobe_items SET status = 'active', archived_at = NULL WHERE id = ?")
        .run(id);
      const current = this.findCurrentVersion(id);
      if (current && current.snapshot !== null && typeof current.snapshot === 'object' && !Array.isArray(current.snapshot)) {
        const snap = current.snapshot as Record<string, unknown>;
        if (snap.status === 'archived') {
          this.database
            .prepare('UPDATE wardrobe_item_versions SET snapshot_json = ? WHERE id = ?')
            .run(JSON.stringify({ ...snap, status: 'confirmed' }), current.id);
        }
      }
      this.syncSearchFtsInTx(id);
    })();
    return this.findItemById(id);
  }

  public recordWear(id: string, wornAt = utcNow()): WardrobeItemRecord | undefined {
    assertUtcIso(wornAt, 'wornAt');
    const item = this.findItemById(id);
    if (!item) return undefined;
    this.database
      .prepare('UPDATE wardrobe_items SET wear_count = wear_count + 1, last_worn_at = @wornAt WHERE id = @id')
      .run({ id, wornAt });
    return this.findItemById(id);
  }

  public searchItemIds(query: string): Set<string> {
    const trimmed = query.trim();
    if (!trimmed) return new Set();
    const matched = new Set<string>();
    const tokens = sanitizeFtsTokens(trimmed);
    const ftsQuery = buildFtsMatchQuery(tokens);

    if (ftsQuery) {
      try {
        const rows = this.database
          .prepare('SELECT item_id FROM wardrobe_search_fts WHERE wardrobe_search_fts MATCH ?')
          .all(ftsQuery) as Array<{ item_id: string }>;
        for (const row of rows) matched.add(row.item_id);
      } catch {
        // Fallback to LIKE only if FTS5 rejects an edge token
      }
    }

    const likePattern = `%${escapeSqlLike(trimmed)}%`;
    const likeRows = this.database
      .prepare(
        `SELECT wi.id
         FROM wardrobe_items wi
         JOIN wardrobe_item_versions wiv
           ON wiv.wardrobe_item_id = wi.id
          AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
         WHERE COALESCE(json_extract(wiv.snapshot_json, '$.name'), wi.slug) LIKE @pattern ESCAPE '\\'
            OR COALESCE(json_extract(wiv.snapshot_json, '$.category'), '') LIKE @pattern ESCAPE '\\'
            OR wi.color_name LIKE @pattern ESCAPE '\\'
            OR wi.material LIKE @pattern ESCAPE '\\'
            OR COALESCE((SELECT group_concat(value, ' ') FROM json_each(COALESCE(json_extract(wiv.snapshot_json, '$.tags'), '[]'))), '') LIKE @pattern ESCAPE '\\'`,
      )
      .all({ pattern: likePattern }) as Array<{ id: string }>;
    for (const row of likeRows) matched.add(row.id);

    return matched;
  }

  public syncSearchFts(itemId: string): void {
    this.database.transaction(() => {
      this.syncSearchFtsInTx(itemId);
    })();
  }

  private syncSearchFtsInTx(itemId: string): void {
    this.database.prepare('DELETE FROM wardrobe_search_fts WHERE item_id = ?').run(itemId);
    this.database
      .prepare(
        `INSERT INTO wardrobe_search_fts (item_id, name, category, color_name, material, tags_text)
         SELECT
           wi.id,
           COALESCE(json_extract(wiv.snapshot_json, '$.name'), wi.slug),
           COALESCE(json_extract(wiv.snapshot_json, '$.category'), 'other'),
           wi.color_name,
           wi.material,
           COALESCE((SELECT group_concat(value, ' ') FROM json_each(COALESCE(json_extract(wiv.snapshot_json, '$.tags'), '[]'))), '')
         FROM wardrobe_items wi
         JOIN wardrobe_item_versions wiv
           ON wiv.wardrobe_item_id = wi.id
          AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
         WHERE wi.id = ? AND wi.status <> 'archived'`,
      )
      .run(itemId);
  }
}
