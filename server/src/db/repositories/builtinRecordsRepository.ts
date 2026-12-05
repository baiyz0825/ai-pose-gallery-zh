import type { SqliteDatabase } from '../database.js';

export type BuiltinRecord = {
  id: string;
  kind: string;
  sourceKey: string;
  assetId: string | null;
  metadata: unknown;
};

type BuiltinRow = {
  id: string;
  kind: string;
  source_key: string;
  asset_id: string | null;
  metadata_json: string;
};

export class BuiltinRecordsRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public list(kind: 'pose' | 'action'): BuiltinRecord[] {
    const rows = this.database.prepare(`
      SELECT id, kind, source_key, asset_id, metadata_json
        FROM builtin_records
       WHERE kind = ?
       ORDER BY source_key, id
    `).all(kind) as BuiltinRow[];
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      sourceKey: row.source_key,
      assetId: row.asset_id,
      metadata: JSON.parse(row.metadata_json) as unknown,
    }));
  }
}
