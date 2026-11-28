import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { assertUtcIso, utcNow } from '../db/database.js';

export type WardrobeItemStatus = 'active' | 'archived';

export type WardrobeItemRecord = {
  id: string;
  slug: string;
  createdAt: string;
  status: WardrobeItemStatus;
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
  return { id: row.id, slug: row.slug, createdAt: row.created_at, status: row.status };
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
  ): { item: WardrobeItemRecord; version: WardrobeItemVersionRecord } {
    assertUtcIso(createdAt, 'createdAt');
    const snapshotJson = JSON.stringify(snapshot);
    if (snapshotJson === undefined) throw new Error('Wardrobe snapshot must be JSON serializable');
    const ids = this.database.transaction(() => {
      const itemId = randomUUID();
      const versionId = randomUUID();
      this.database
        .prepare('INSERT INTO wardrobe_items (id, slug, status, created_at) VALUES (@id, @slug, \'active\', @createdAt)')
        .run({ id: itemId, slug, createdAt });
      this.database
        .prepare(`
          INSERT INTO wardrobe_item_versions
            (id, wardrobe_item_id, version, asset_id, snapshot_json, created_at)
          VALUES (@id, @wardrobeItemId, 1, @assetId, @snapshotJson, @createdAt)
        `)
        .run({ id: versionId, wardrobeItemId: itemId, assetId, snapshotJson, createdAt });
      return { itemId, versionId };
    })();
    const item = this.findItemById(ids.itemId);
    const version = this.findVersionById(ids.versionId);
    if (!item || !version) throw new Error('Created wardrobe item or version could not be loaded');
    return { item, version };
  }

  public findItemById(id: string): WardrobeItemRecord | undefined {
    const row = this.database
      .prepare('SELECT id, slug, status, created_at FROM wardrobe_items WHERE id = ?')
      .get(id) as ItemRow | undefined;
    return row ? toItem(row) : undefined;
  }

  public findItemBySlug(slug: string): WardrobeItemRecord | undefined {
    const row = this.database
      .prepare('SELECT id, slug, status, created_at FROM wardrobe_items WHERE slug = ?')
      .get(slug) as ItemRow | undefined;
    return row ? toItem(row) : undefined;
  }

  public listItems(includeArchived = false): WardrobeItemRecord[] {
    const rows = this.database
      .prepare(`
        SELECT id, slug, status, created_at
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
      return id;
    });
    return this.findVersionById(insert()) as WardrobeItemVersionRecord;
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
    this.database
      .prepare("UPDATE wardrobe_items SET status = 'archived' WHERE id = ?")
      .run(id);
    return this.findItemById(id);
  }
}
