import { randomUUID } from 'node:crypto';
import type { SqliteDatabase } from '../database.js';
import { assertUtcIso, utcNow } from '../database.js';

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

export type CreateAssetVariantInput = {
  id?: string;
  assetId: string;
  variantKind: string;
  objectKey: string;
  objectSha256: string;
  objectPath: string;
  createdAt?: string;
};

export type AssetVariantRecord = {
  id: string;
  assetId: string;
  variantKind: string;
  objectKey: string;
  objectSha256: string;
  objectPath: string;
  createdAt: string;
};

export type CreateAssetMetadataInput = {
  id?: string;
  assetId: string;
  version: number;
  dataJson: string;
  source: string;
  confirmation?: string | null;
  confirmedAt?: string | null;
  createdAt?: string;
};

export type AssetMetadataRecord = {
  id: string;
  assetId: string;
  version: number;
  dataJson: string;
  source: string;
  confirmation: string | null;
  confirmedAt: string | null;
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

export type LegacyAssetRefInsertResult = {
  record: LegacyAssetRefRecord;
  created: boolean;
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

type AssetVariantRow = {
  id: string;
  asset_id: string;
  variant_kind: string;
  object_key: string;
  object_sha256: string;
  object_path: string;
  created_at: string;
};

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

function assertSha256(value: string, fieldName: string): void {
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error(`${fieldName} must be a 64-character hexadecimal SHA-256`);
  }
}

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

function assertLocator(value: string, fieldName: string): void {
  if (!value.trim()) {
    throw new Error(`${fieldName} must be a non-empty locator`);
  }
}

function assertStorageKey(value: string): void {
  if (!value.trim() || /^(?:[A-Za-z]:[\\/]|[\\/])/.test(value) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) {
    throw new Error('storageKey must be a safe relative locator');
  }
}

function assertOptionalUtc(value: string | null | undefined, fieldName: string): void {
  if (value !== null && value !== undefined) {
    assertUtcIso(value, fieldName);
  }
}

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

function toVariantRecord(row: AssetVariantRow): AssetVariantRecord {
  return {
    id: row.id,
    assetId: row.asset_id,
    variantKind: row.variant_kind,
    objectKey: row.object_key,
    objectSha256: row.object_sha256,
    objectPath: row.object_path,
    createdAt: row.created_at,
  };
}

function toMetadataRecord(row: AssetMetadataRow): AssetMetadataRecord {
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

export class AssetsRepository {
  public constructor(private readonly database: SqliteDatabase) {}

  public create(input: CreateAssetInput): AssetRecord {
    const id = randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertSha256(input.sha256, 'sha256');
    assertStorageKey(input.storageKey);
    assertUtcIso(createdAt, 'createdAt');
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
        createdAt,
      });

    return this.findById(id) as AssetRecord;
  }

  public findById(id: string): AssetRecord | undefined {
    const row = this.database.prepare('SELECT * FROM asset_objects WHERE id = ?').get(id) as AssetRow | undefined;
    return row ? toAssetRecord(row) : undefined;
  }

  public list(): AssetRecord[] {
    const rows = this.database.prepare('SELECT * FROM asset_objects ORDER BY created_at, id').all() as AssetRow[];
    return rows.map(toAssetRecord);
  }

  public findBySha256(sha256: string): AssetRecord | undefined {
    const row = this.database.prepare('SELECT * FROM asset_objects WHERE sha256 = ?').get(sha256) as AssetRow | undefined;
    return row ? toAssetRecord(row) : undefined;
  }

  public updateMetadataStatus(id: string, metadataStatus: MetadataStatus): AssetRecord {
    const result = this.database.prepare('UPDATE asset_objects SET metadata_status = ? WHERE id = ?').run(metadataStatus, id);
    if (result.changes === 0) throw new Error(`Asset ${id} was not found`);
    return this.findById(id) as AssetRecord;
  }

  public updateKind(id: string, kind: AssetKind): AssetRecord {
    const result = this.database.prepare('UPDATE asset_objects SET kind = ? WHERE id = ?').run(kind, id);
    if (result.changes === 0) throw new Error(`Asset ${id} was not found`);
    return this.findById(id) as AssetRecord;
  }

  public createVariant(input: CreateAssetVariantInput): AssetVariantRecord {
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertLocator(input.objectKey, 'objectKey');
    assertLocator(input.objectPath, 'objectPath');
    assertSha256(input.objectSha256, 'objectSha256');
    assertUtcIso(createdAt, 'createdAt');
    this.database
      .prepare(
        `INSERT INTO asset_variants
          (id, asset_id, variant_kind, object_key, object_sha256, object_path, created_at)
         VALUES (@id, @assetId, @variantKind, @objectKey, @objectSha256, @objectPath, @createdAt)`,
      )
      .run({ ...input, id, createdAt });
    return this.findVariantById(id) as AssetVariantRecord;
  }

  public findVariantById(id: string): AssetVariantRecord | undefined {
    const row = this.database.prepare('SELECT * FROM asset_variants WHERE id = ?').get(id) as AssetVariantRow | undefined;
    return row ? toVariantRecord(row) : undefined;
  }

  public upsertVariant(input: CreateAssetVariantInput): AssetVariantRecord {
    const existing = this.findVariant(input.assetId, input.variantKind);
    if (!existing) return this.createVariant(input);
    assertLocator(input.objectKey, 'objectKey');
    assertLocator(input.objectPath, 'objectPath');
    assertSha256(input.objectSha256, 'objectSha256');
    this.database
      .prepare(
        `UPDATE asset_variants
            SET object_key = @objectKey, object_sha256 = @objectSha256, object_path = @objectPath
          WHERE id = @id`,
      )
      .run({ id: existing.id, objectKey: input.objectKey, objectSha256: input.objectSha256, objectPath: input.objectPath });
    return this.findVariantById(existing.id) as AssetVariantRecord;
  }

  public findVariant(assetId: string, variantKind: string): AssetVariantRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM asset_variants WHERE asset_id = ? AND variant_kind = ?')
      .get(assetId, variantKind) as AssetVariantRow | undefined;
    return row ? toVariantRecord(row) : undefined;
  }

  public listVariants(assetId: string): AssetVariantRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM asset_variants WHERE asset_id = ? ORDER BY variant_kind')
      .all(assetId) as AssetVariantRow[];
    return rows.map(toVariantRecord);
  }

  public createMetadata(input: CreateAssetMetadataInput): AssetMetadataRecord {
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? utcNow();
    assertJson(input.dataJson, 'dataJson');
    assertOptionalUtc(input.confirmedAt, 'confirmedAt');
    assertUtcIso(createdAt, 'createdAt');
    this.database
      .prepare(
        `INSERT INTO asset_metadata
          (id, asset_id, version, data_json, source, confirmation, confirmed_at, created_at)
         VALUES (@id, @assetId, @version, @dataJson, @source, @confirmation, @confirmedAt, @createdAt)`,
      )
      .run({
        ...input,
        id,
        confirmation: input.confirmation ?? null,
        confirmedAt: input.confirmedAt ?? null,
        createdAt,
      });
    return this.findMetadataById(id) as AssetMetadataRecord;
  }

  public findMetadataById(id: string): AssetMetadataRecord | undefined {
    const row = this.database.prepare('SELECT * FROM asset_metadata WHERE id = ?').get(id) as AssetMetadataRow | undefined;
    return row ? toMetadataRecord(row) : undefined;
  }

  public upsertMetadata(input: CreateAssetMetadataInput): AssetMetadataRecord {
    const existing = this.findMetadata(input.assetId, input.version);
    if (!existing) return this.createMetadata(input);
    assertJson(input.dataJson, 'dataJson');
    assertOptionalUtc(input.confirmedAt, 'confirmedAt');
    this.database
      .prepare(
        `UPDATE asset_metadata
            SET data_json = @dataJson, source = @source, confirmation = @confirmation, confirmed_at = @confirmedAt
          WHERE id = @id`,
      )
      .run({
        id: existing.id,
        dataJson: input.dataJson,
        source: input.source,
        confirmation: input.confirmation ?? null,
        confirmedAt: input.confirmedAt ?? null,
      });
    return this.findMetadataById(existing.id) as AssetMetadataRecord;
  }

  public findMetadata(assetId: string, version: number): AssetMetadataRecord | undefined {
    const row = this.database
      .prepare('SELECT * FROM asset_metadata WHERE asset_id = ? AND version = ?')
      .get(assetId, version) as AssetMetadataRow | undefined;
    return row ? toMetadataRecord(row) : undefined;
  }

  public listMetadata(assetId: string): AssetMetadataRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM asset_metadata WHERE asset_id = ? ORDER BY version')
      .all(assetId) as AssetMetadataRow[];
    return rows.map(toMetadataRecord);
  }

  public insertOrIgnoreLegacyAssetRef(input: LegacyAssetRefInput): LegacyAssetRefInsertResult {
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

  public createLegacyAssetRef(input: LegacyAssetRefInput): LegacyAssetRefRecord {
    if (this.findLegacyAssetRef(input.sourceRoot, input.relativePath, input.legacyId)) {
      throw new Error('Legacy asset reference already exists');
    }
    return this.insertOrIgnoreLegacyAssetRef({ ...input, id: input.id ?? randomUUID() }).record;
  }

  public upsertLegacyAssetRef(input: LegacyAssetRefInput): LegacyAssetRefInsertResult {
    assertJson(input.sourceMetadataJson, 'sourceMetadataJson');
    const existing = this.findLegacyAssetRef(input.sourceRoot, input.relativePath, input.legacyId);
    if (!existing) return this.insertOrIgnoreLegacyAssetRef(input);
    this.database.prepare(`
      UPDATE legacy_asset_refs
         SET asset_id = COALESCE(@assetId, asset_id),
             import_batch_id = COALESCE(@importBatchId, import_batch_id),
             source_metadata_json = @sourceMetadataJson
       WHERE id = @id
    `).run({
      id: existing.id,
      assetId: input.assetId ?? null,
      importBatchId: input.importBatchId ?? null,
      sourceMetadataJson: input.sourceMetadataJson ?? null,
    });
    return { record: this.findLegacyAssetRefById(existing.id) as LegacyAssetRefRecord, created: false };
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

  public listLegacyAssetRefs(sourceRoot?: string): LegacyAssetRefRecord[] {
    const rows = sourceRoot
      ? this.database
          .prepare('SELECT * FROM legacy_asset_refs WHERE source_root = ? ORDER BY relative_path, legacy_id')
          .all(sourceRoot)
      : this.database.prepare('SELECT * FROM legacy_asset_refs ORDER BY source_root, relative_path, legacy_id').all();
    return (rows as LegacyAssetRefRow[]).map(toLegacyRecord);
  }
}
