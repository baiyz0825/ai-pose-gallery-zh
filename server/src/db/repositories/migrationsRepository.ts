import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../database.js';
import { assertUtcIso, utcNow } from '../database.js';

export type SchemaMigration = {
  version: number;
  name: string;
};

export type MigrationBatchStatus = 'pending' | 'running' | 'completed' | 'failed';

export type MigrationBatchInput = {
  id?: string;
  sourceRoot: string;
  status: MigrationBatchStatus;
  startedAt?: string;
  createdAt?: string;
};

export type MigrationBatchRecord = {
  id: string;
  sourceRoot: string;
  status: MigrationBatchStatus;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
};

export type MigrationEntryInput = {
  id?: string;
  relativePath: string;
  status: string;
  assetId?: string | null;
  errorMessage?: string | null;
  sourceMetadataJson?: string | null;
  createdAt?: string;
};

export type MigrationEntryRecord = {
  id: string;
  batchId: string;
  relativePath: string;
  status: string;
  assetId: string | null;
  errorMessage: string | null;
  sourceMetadataJson: string | null;
  createdAt: string;
};

export type LegacyAssetRefInput = {
  id?: string;
  sourceRoot: string;
  relativePath: string;
  legacyId: string;
  assetId?: string | null;
  importBatchId?: string | null;
  sourceMetadataJson?: string | null;
  createdAt?: string;
};

export type LegacyAssetRefRecord = {
  id: string;
  sourceRoot: string;
  relativePath: string;
  legacyId: string;
  assetId: string | null;
  importBatchId: string | null;
  sourceMetadataJson: string | null;
  createdAt: string;
};

export type InsertResult<T> = {
  record: T;
  created: boolean;
};

type MigrationBatchRow = {
  id: string;
  source_root: string;
  status: MigrationBatchStatus;
  started_at: string;
  finished_at: string | null;
  created_at: string;
};

type MigrationEntryRow = {
  id: string;
  batch_id: string;
  relative_path: string;
  status: string;
  asset_id: string | null;
  error_message: string | null;
  source_metadata_json: string | null;
  created_at: string;
};

type LegacyAssetRefRow = {
  id: string;
  source_root: string;
  relative_path: string;
  legacy_id: string;
  asset_id: string | null;
  import_batch_id: string | null;
  source_metadata_json: string | null;
  created_at: string;
};

function assertJson(value: string | null | undefined, fieldName: string): void {
  if (value === null || value === undefined) {
    return;
  }
  try {
    JSON.parse(value);
  } catch {
    throw new Error(`${fieldName} contains invalid JSON`);
  }
}

function toBatchRecord(row: MigrationBatchRow): MigrationBatchRecord {
  return {
    id: row.id,
    sourceRoot: row.source_root,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
  };
}

function toEntryRecord(row: MigrationEntryRow): MigrationEntryRecord {
  return {
    id: row.id,
    batchId: row.batch_id,
    relativePath: row.relative_path,
    status: row.status,
    assetId: row.asset_id,
    errorMessage: row.error_message,
    sourceMetadataJson: row.source_metadata_json,
    createdAt: row.created_at,
  };
}

function toLegacyRecord(row: LegacyAssetRefRow): LegacyAssetRefRecord {
  return {
    id: row.id,
    sourceRoot: row.source_root,
    relativePath: row.relative_path,
    legacyId: row.legacy_id,
    assetId: row.asset_id,
    importBatchId: row.import_batch_id,
    sourceMetadataJson: row.source_metadata_json,
    createdAt: row.created_at,
  };
}

export class MigrationsRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public list(): SchemaMigration[] {
    return this.database
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all() as SchemaMigration[];
  }

  public apply(version: number, name: string, appliedAt = utcNow()): void {
    assertUtcIso(appliedAt, 'appliedAt');
    const apply = this.database.transaction(() => {
      const existing = this.database
        .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
        .get(version) as SchemaMigration | undefined;
      if (existing) {
        if (existing.name !== name) {
          throw new Error(`Schema migration ${version} already has a different name`);
        }
        return;
      }
      this.database
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(version, name, appliedAt);
    });
    apply();
  }

  public createBatch(input: MigrationBatchInput): MigrationBatchRecord {
    const id = input.id ?? randomUUID();
    const startedAt = input.startedAt ?? utcNow();
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(startedAt, 'startedAt');
    assertUtcIso(createdAt, 'createdAt');
    this.database
      .prepare(
        `INSERT INTO migration_batches
          (id, source_root, status, started_at, created_at)
         VALUES (@id, @sourceRoot, @status, @startedAt, @createdAt)`,
      )
      .run({ id, sourceRoot: input.sourceRoot, status: input.status, startedAt, createdAt });
    return this.findBatchById(id) as MigrationBatchRecord;
  }

  public findBatchById(id: string): MigrationBatchRecord | undefined {
    const row = this.database.prepare('SELECT * FROM migration_batches WHERE id = ?').get(id) as MigrationBatchRow | undefined;
    return row ? toBatchRecord(row) : undefined;
  }

  public insertOrIgnoreEntry(batchId: string, input: MigrationEntryInput): InsertResult<MigrationEntryRecord> {
    assertJson(input.sourceMetadataJson, 'sourceMetadataJson');
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const result = this.database
      .prepare(
        `INSERT OR IGNORE INTO migration_entries
          (id, batch_id, relative_path, status, asset_id, error_message, source_metadata_json, created_at)
         VALUES (@id, @batchId, @relativePath, @status, @assetId, @errorMessage,
           @sourceMetadataJson, @createdAt)`,
      )
      .run({
        id,
        batchId,
        relativePath: input.relativePath,
        status: input.status,
        assetId: input.assetId ?? null,
        errorMessage: input.errorMessage ?? null,
        sourceMetadataJson: input.sourceMetadataJson ?? null,
        createdAt,
      });
    const record = this.findEntry(batchId, input.relativePath);
    if (!record) {
      throw new Error(`Migration entry ${batchId}/${input.relativePath} was not created or found`);
    }
    return { record, created: result.changes > 0 };
  }

  public upsertEntry(batchId: string, input: MigrationEntryInput): InsertResult<MigrationEntryRecord> {
    return this.insertOrIgnoreEntry(batchId, input);
  }

  public insertOrIgnoreMigrationEntry(batchId: string, input: MigrationEntryInput): InsertResult<MigrationEntryRecord> {
    return this.insertOrIgnoreEntry(batchId, input);
  }

  public addEntry(batchId: string, input: MigrationEntryInput): MigrationEntryRecord {
    return this.insertOrIgnoreEntry(batchId, input).record;
  }

  public findEntry(batchId: string, relativePath: string): MigrationEntryRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM migration_entries WHERE batch_id = ? AND relative_path = ?')
      .get(batchId, relativePath) as MigrationEntryRow | undefined;
    return row ? toEntryRecord(row) : undefined;
  }

  public listEntries(batchId: string): MigrationEntryRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM migration_entries WHERE batch_id = ? ORDER BY relative_path')
      .all(batchId) as MigrationEntryRow[];
    return rows.map(toEntryRecord);
  }

  public insertOrIgnoreLegacyAssetRef(input: LegacyAssetRefInput): InsertResult<LegacyAssetRefRecord> {
    assertJson(input.sourceMetadataJson, 'sourceMetadataJson');
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const result = this.database
      .prepare(
        `INSERT OR IGNORE INTO legacy_asset_refs
          (id, source_root, relative_path, legacy_id, asset_id, import_batch_id, source_metadata_json, created_at)
         VALUES (@id, @sourceRoot, @relativePath, @legacyId, @assetId, @importBatchId,
           @sourceMetadataJson, @createdAt)`,
      )
      .run({
        id,
        sourceRoot: input.sourceRoot,
        relativePath: input.relativePath,
        legacyId: input.legacyId,
        assetId: input.assetId ?? null,
        importBatchId: input.importBatchId ?? null,
        sourceMetadataJson: input.sourceMetadataJson ?? null,
        createdAt,
      });
    const record = this.findLegacyAssetRef(input.sourceRoot, input.relativePath, input.legacyId);
    if (!record) {
      throw new Error(`Legacy asset reference ${input.sourceRoot}/${input.relativePath} was not created or found`);
    }
    return { record, created: result.changes > 0 };
  }

  public upsertLegacyAssetRef(input: LegacyAssetRefInput): InsertResult<LegacyAssetRefRecord> {
    return this.insertOrIgnoreLegacyAssetRef(input);
  }

  public insertOrIgnoreLegacyRef(input: LegacyAssetRefInput): InsertResult<LegacyAssetRefRecord> {
    return this.insertOrIgnoreLegacyAssetRef(input);
  }

  public findLegacyAssetRef(sourceRoot: string, relativePath: string, legacyId: string): LegacyAssetRefRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT * FROM legacy_asset_refs
         WHERE source_root = ? AND relative_path = ? AND legacy_id = ?`,
      )
      .get(sourceRoot, relativePath, legacyId) as LegacyAssetRefRow | undefined;
    return row ? toLegacyRecord(row) : undefined;
  }

  public findLegacyAssetRefById(id: string): LegacyAssetRefRecord | undefined {
    const row = this.database.prepare('SELECT * FROM legacy_asset_refs WHERE id = ?').get(id) as LegacyAssetRefRow | undefined;
    return row ? toLegacyRecord(row) : undefined;
  }
}
