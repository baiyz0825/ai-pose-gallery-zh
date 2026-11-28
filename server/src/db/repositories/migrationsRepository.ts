import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../database.js';
import { utcNow } from '../database.js';

export type SchemaMigration = {
  version: number;
  name: string;
};

export type MigrationBatchStatus = 'pending' | 'running' | 'completed' | 'failed';

export type MigrationBatchInput = {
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
  relativePath: string;
  status: string;
  assetId?: string | null;
  errorMessage?: string | null;
  sourceMetadataJson?: string | null;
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

export class MigrationsRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public list(): SchemaMigration[] {
    return this.database
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version')
      .all() as SchemaMigration[];
  }

  public apply(version: number, name: string, appliedAt = utcNow()): void {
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
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO migration_batches
          (id, source_root, status, started_at, created_at)
         VALUES (@id, @sourceRoot, @status, @startedAt, @createdAt)`,
      )
      .run({
        id,
        sourceRoot: input.sourceRoot,
        status: input.status,
        startedAt: input.startedAt ?? utcNow(),
        createdAt: input.createdAt ?? utcNow(),
      });
    return this.findBatchById(id) as MigrationBatchRecord;
  }

  public findBatchById(id: string): MigrationBatchRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM migration_batches WHERE id = ?')
      .get(id) as MigrationBatchRow | undefined;
    return row ? toBatchRecord(row) : undefined;
  }

  public addEntry(batchId: string, input: MigrationEntryInput): MigrationEntryRecord {
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO migration_entries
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
        createdAt: utcNow(),
      });
    return this.listEntries(batchId).find((entry) => entry.id === id) as MigrationEntryRecord;
  }

  public listEntries(batchId: string): MigrationEntryRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM migration_entries WHERE batch_id = ? ORDER BY relative_path')
      .all(batchId) as MigrationEntryRow[];
    return rows.map(toEntryRecord);
  }
}
