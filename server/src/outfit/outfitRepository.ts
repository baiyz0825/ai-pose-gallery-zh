import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { assertUtcIso, utcNow } from '../db/database.js';

export type OutfitRecord = {
  id: string;
  name: string;
  createdAt: string;
};

export type OutfitVersionRecord = {
  id: string;
  outfitId: string;
  version: number;
  snapshot: unknown;
  createdAt: string;
};

export type OutfitMemberRecord = {
  id: string;
  outfitVersionId: string;
  wardrobeItemVersionId: string;
  slot: string;
  snapshot: unknown;
  createdAt: string;
};

type OutfitRow = { id: string; name: string; created_at: string };
type VersionRow = { id: string; outfit_id: string; version: number; snapshot_json: string; created_at: string };
type MemberRow = { id: string; outfit_version_id: string; wardrobe_item_version_id: string; slot: string; snapshot_json: string; created_at: string };

function parseSnapshot(value: string): unknown {
  try { return JSON.parse(value); } catch { throw new Error('Stored outfit snapshot is invalid'); }
}

function toOutfit(row: OutfitRow): OutfitRecord {
  return { id: row.id, name: row.name, createdAt: row.created_at };
}

function toVersion(row: VersionRow): OutfitVersionRecord {
  return { id: row.id, outfitId: row.outfit_id, version: row.version, snapshot: parseSnapshot(row.snapshot_json), createdAt: row.created_at };
}

function toMember(row: MemberRow): OutfitMemberRecord {
  return {
    id: row.id,
    outfitVersionId: row.outfit_version_id,
    wardrobeItemVersionId: row.wardrobe_item_version_id,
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

export class OutfitRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public createWithVersion(name: string, members: OutfitMemberInput[], createdAt = utcNow()): { outfit: OutfitRecord; version: OutfitVersionRecord } {
    assertUtcIso(createdAt, 'createdAt');
    const ids = this.database.transaction(() => {
      const outfitId = randomUUID();
      const versionId = randomUUID();
      const snapshotJson = JSON.stringify({ name, members });
      if (snapshotJson === undefined) throw new Error('Outfit snapshot must be JSON serializable');
      this.database.prepare('INSERT INTO outfits (id, name, created_at) VALUES (?, ?, ?)').run(outfitId, name, createdAt);
      this.database.prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json, created_at) VALUES (?, ?, 1, ?, ?)').run(versionId, outfitId, snapshotJson, createdAt);
      this.insertMembers(versionId, members, createdAt);
      return { outfitId, versionId };
    })();
    const outfit = this.findById(ids.outfitId);
    const version = this.findVersionById(ids.versionId);
    if (!outfit || !version) throw new Error('Created outfit or version could not be loaded');
    return { outfit, version };
  }

  public createVersion(outfitId: string, members: OutfitMemberInput[], createdAt = utcNow()): OutfitVersionRecord {
    assertUtcIso(createdAt, 'createdAt');
    const id = this.database.transaction(() => {
      const next = this.database.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS version FROM outfit_versions WHERE outfit_id = ?').get(outfitId) as { version: number };
      const versionId = randomUUID();
      const snapshotJson = JSON.stringify({ members });
      if (snapshotJson === undefined) throw new Error('Outfit snapshot must be JSON serializable');
      this.database.prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)').run(versionId, outfitId, next.version, snapshotJson, createdAt);
      this.insertMembers(versionId, members, createdAt);
      return versionId;
    })();
    const version = this.findVersionById(id);
    if (!version) throw new Error('Created outfit version could not be loaded');
    return version;
  }

  private insertMembers(versionId: string, members: OutfitMemberInput[], createdAt: string): void {
    for (const member of members) {
      const snapshotJson = JSON.stringify(member.snapshot);
      if (snapshotJson === undefined) throw new Error('Outfit member snapshot must be JSON serializable');
      this.database.prepare(`
        INSERT INTO outfit_version_members
          (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), versionId, member.wardrobeItemVersionId, member.slot, snapshotJson, createdAt);
    }
  }

  public findById(id: string): OutfitRecord | undefined {
    const row = this.database.prepare('SELECT id, name, created_at FROM outfits WHERE id = ?').get(id) as OutfitRow | undefined;
    return row ? toOutfit(row) : undefined;
  }

  public list(): OutfitRecord[] {
    const rows = this.database.prepare('SELECT id, name, created_at FROM outfits ORDER BY created_at, id').all() as OutfitRow[];
    return rows.map(toOutfit);
  }

  public findCurrentVersion(outfitId: string): OutfitVersionRecord | undefined {
    const row = this.database.prepare('SELECT * FROM outfit_versions WHERE outfit_id = ? ORDER BY version DESC LIMIT 1').get(outfitId) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public findVersionById(id: string): OutfitVersionRecord | undefined {
    const row = this.database.prepare('SELECT * FROM outfit_versions WHERE id = ?').get(id) as VersionRow | undefined;
    return row ? toVersion(row) : undefined;
  }

  public listVersions(outfitId: string): OutfitVersionRecord[] {
    const rows = this.database.prepare('SELECT * FROM outfit_versions WHERE outfit_id = ? ORDER BY version').all(outfitId) as VersionRow[];
    return rows.map(toVersion);
  }

  public listMembers(versionId: string): OutfitMemberRecord[] {
    const rows = this.database.prepare('SELECT * FROM outfit_version_members WHERE outfit_version_id = ? ORDER BY slot, id').all(versionId) as MemberRow[];
    return rows.map(toMember);
  }
}
