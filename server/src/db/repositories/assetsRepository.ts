import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../database.js';
import { utcNow } from '../database.js';

export type AssetKind = 'reference' | 'wardrobe' | 'generated';
export type MetadataStatus = 'pending' | 'parsed' | 'confirmed' | 'failed';

export type CreateAssetInput = {
  kind: AssetKind;
  source: string;
  sha256: string;
  mime: string;
  extension: string;
  byteSize: number;
  width?: number | null;
  height?: number | null;
  storageKey: string;
  metadataStatus: MetadataStatus;
  createdAt?: string;
};

export type AssetRecord = {
  id: string;
  kind: AssetKind;
  source: string;
  sha256: string;
  mime: string;
  extension: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  storageKey: string;
  metadataStatus: MetadataStatus;
  createdAt: string;
};

type AssetRow = {
  id: string;
  kind: AssetKind;
  source: string;
  sha256: string;
  mime: string;
  extension: string;
  byte_size: number;
  width: number | null;
  height: number | null;
  storage_key: string;
  metadata_status: MetadataStatus;
  created_at: string;
};

function toAssetRecord(row: AssetRow): AssetRecord {
  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    sha256: row.sha256,
    mime: row.mime,
    extension: row.extension,
    byteSize: row.byte_size,
    width: row.width,
    height: row.height,
    storageKey: row.storage_key,
    metadataStatus: row.metadata_status,
    createdAt: row.created_at,
  };
}

export class AssetsRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public create(input: CreateAssetInput): AssetRecord {
    const id = randomUUID();
    this.database
      .prepare(
        `INSERT INTO asset_objects
          (id, kind, source, sha256, mime, extension, byte_size, width, height,
           storage_key, metadata_status, created_at)
         VALUES (@id, @kind, @source, @sha256, @mime, @extension, @byteSize, @width, @height,
           @storageKey, @metadataStatus, @createdAt)`,
      )
      .run({
        id,
        kind: input.kind,
        source: input.source,
        sha256: input.sha256,
        mime: input.mime,
        extension: input.extension,
        byteSize: input.byteSize,
        width: input.width ?? null,
        height: input.height ?? null,
        storageKey: input.storageKey,
        metadataStatus: input.metadataStatus,
        createdAt: input.createdAt ?? utcNow(),
      });

    return this.findById(id) as AssetRecord;
  }

  public findById(id: string): AssetRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM asset_objects WHERE id = ?')
      .get(id) as AssetRow | undefined;
    return row ? toAssetRecord(row) : undefined;
  }

  public findBySha256(sha256: string): AssetRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM asset_objects WHERE sha256 = ?')
      .get(sha256) as AssetRow | undefined;
    return row ? toAssetRecord(row) : undefined;
  }
}
