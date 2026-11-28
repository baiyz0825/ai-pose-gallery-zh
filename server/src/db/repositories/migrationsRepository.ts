import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../database.js';
import { assertUtcIso, utcNow } from '../database.js';
import {
  applySchemaMigration,
  findSchemaMigration,
  type SchemaMigrationDefinition,
} from '../migrations.js';

export type SchemaMigration = {
  version: number;
  name: string;
};

export type MigrationBatchStatus = 'pending' | 'running' | 'completed' | 'failed';

export type MigrationBatchCounts = {
  total: number;
  imported: number;
  failed: number;
};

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
  counts: MigrationBatchCounts;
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
  total_count: number;
  imported_count: number;
  failed_count: number;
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

function assertCounts(counts: MigrationBatchCounts): void {
  for (const [name, value] of Object.entries(counts)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`counts.${name} must be a non-negative integer`);
    }
  }
}

function toBatchRecord(row: MigrationBatchRow): MigrationBatchRecord {
  return {
    id: row.id,
    sourceRoot: row.source_root,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    counts: {
      total: row.total_count,
      imported: row.imported_count,
      failed: row.failed_count,
    },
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

  public apply(
    migration: number | SchemaMigrationDefinition,
    nameOrAppliedAt?: string,
    appliedAt = utcNow(),
  ): void {
    if (typeof migration === 'number') {
      const existing = this.database
        .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
        .get(migration) as SchemaMigration | undefined;
      if (existing) {
        if (nameOrAppliedAt !== undefined && existing.name !== nameOrAppliedAt) {
          throw new Error(`Schema migration ${migration} already has a different name`);
        }
        return;
      }
    }
    const definition = typeof migration === 'number' ? findSchemaMigration(migration, nameOrAppliedAt) : migration;
    const effectiveAppliedAt = typeof migration === 'number' ? appliedAt : nameOrAppliedAt ?? appliedAt;
    assertUtcIso(effectiveAppliedAt, 'appliedAt');
    const existing = this.database
      .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
      .get(definition.version) as SchemaMigration | undefined;
    if (existing) {
      if (existing.name !== definition.name) {
        throw new Error(`Schema migration ${definition.version} already has a different name`);
      }
      return;
    }
    applySchemaMigration(this.database, definition, effectiveAppliedAt);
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

  public finishBatch(
    id: string,
    input: { status: MigrationBatchStatus; finishedAt?: string | null; counts: MigrationBatchCounts },
  ): MigrationBatchRecord {
    const finishedAt = input.finishedAt ?? utcNow();
    assertUtcIso(finishedAt, 'finishedAt');
    assertCounts(input.counts);
    const result = this.database
      .prepare(
        `UPDATE migration_batches
            SET status = @status,
                finished_at = @finishedAt,
                total_count = @total,
                imported_count = @imported,
                failed_count = @failed
          WHERE id = @id`,
      )
      .run({
        id,
        status: input.status,
        finishedAt,
        total: input.counts.total,
        imported: input.counts.imported,
        failed: input.counts.failed,
      });
    if (result.changes === 0) {
      throw new Error(`Migration batch ${id} was not found`);
    }
    return this.findBatchById(id) as MigrationBatchRecord;
  }

  public insertOrIgnoreEntry(batchId: string, input: MigrationEntryInput): InsertResult<MigrationEntryRecord> {
    assertJson(input.sourceMetadataJson, 'sourceMetadataJson');
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertUtcIso(createdAt, 'createdAt');
    const existing = this.findEntry(batchId, input.relativePath);
    this.database
      .prepare(
        `INSERT INTO migration_entries
          (id, batch_id, relative_path, status, asset_id, error_message, source_metadata_json, created_at)
         VALUES (@id, @batchId, @relativePath, @status, @assetId, @errorMessage,
           @sourceMetadataJson, @createdAt)
         ON CONFLICT (batch_id, relative_path) DO UPDATE SET
           status = excluded.status,
           asset_id = excluded.asset_id,
           error_message = excluded.error_message,
           source_metadata_json = excluded.source_metadata_json`,
      )
      .run({
        id: existing?.id ?? id,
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
    return { record, created: !existing };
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
    const existing = this.findLegacyAssetRef(input.sourceRoot, input.relativePath, input.legacyId);
    this.database
      .prepare(
        `INSERT INTO legacy_asset_refs
          (id, source_root, relative_path, legacy_id, asset_id, import_batch_id, source_metadata_json, created_at)
         VALUES (@id, @sourceRoot, @relativePath, @legacyId, @assetId, @importBatchId,
           @sourceMetadataJson, @createdAt)
         ON CONFLICT (source_root, relative_path, legacy_id) DO UPDATE SET
           asset_id = excluded.asset_id,
           import_batch_id = excluded.import_batch_id,
           source_metadata_json = excluded.source_metadata_json`,
      )
      .run({
        id: existing?.id ?? id,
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
    return { record, created: !existing };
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
