import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository, type AssetKind } from '../db/repositories/assetsRepository.js';
import { MigrationsRepository } from '../db/repositories/migrationsRepository.js';
import { scanLegacy, type LegacyCandidate, type LegacyScanError, type LegacyScanResult } from './legacyScanner.js';

export type LegacyImportOptions = {
  sourceRoot: string;
  database: SqliteDatabase;
  store: ContentAddressedStore;
  dryRun?: boolean;
  batchId?: string;
  assetKind?: AssetKind;
  source?: string;
};

export type LegacyImportSummary = {
  batchId?: string;
  scanned: number;
  imported: number;
  skipped: number;
  conflicts: number;
  missing: number;
  failed: number;
  errors: string[];
};

export class LegacyImporter {
  public constructor(private readonly options: LegacyImportOptions) {}

  public async run(overrides: Pick<LegacyImportOptions, 'dryRun' | 'batchId'> = {}): Promise<LegacyImportSummary> {
    const dryRun = overrides.dryRun ?? this.options.dryRun ?? false;
    const scan = await scanLegacy(this.options.sourceRoot);
    const summary: LegacyImportSummary = {
      scanned: scan.candidates.length + scan.missing.length,
      imported: 0,
      skipped: 0,
      conflicts: 0,
      missing: scan.missing.length,
      failed: 0,
      errors: scan.errors.map(formatScanError),
    };

    if (dryRun) {
      for (const candidate of scan.candidates) {
        try {
          const bytes = await fs.promises.readFile(candidate.absolutePath);
          createHash('sha256').update(bytes).digest('hex');
          summary.imported += 1;
        } catch (error) {
          summary.failed += 1;
          summary.errors.push(`${candidate.relativePath}: ${formatError(error)}`);
        }
      }
      summary.failed += scan.missing.length + scan.errors.length;
      if (scan.missing.length > 0) summary.errors.push(`Missing legacy images: ${scan.missing.length}`);
      return summary;
    }

    const database = this.options.database;
    const assets = new AssetsRepository(database);
    const migrations = new MigrationsRepository(database);
    const batch = migrations.createBatch({
      id: overrides.batchId ?? this.options.batchId,
      sourceRoot: path.resolve(this.options.sourceRoot),
      status: 'running',
    });
    summary.batchId = batch.id;

    for (const error of scan.errors) {
      summary.failed += 1;
      await safelyUpsertFailedEntry(migrations, batch.id, error.path, error.message);
    }
    for (const missing of scan.missing) {
      summary.failed += 1;
      const message = `Missing legacy image: ${missing.relativePath}`;
      summary.errors.push(message);
      await safelyUpsertFailedEntry(migrations, batch.id, missing.relativePath, message, missing.sourceMetadataJson);
      try {
        assets.upsertLegacyAssetRef({
          sourceRoot: path.resolve(this.options.sourceRoot),
          relativePath: missing.relativePath,
          legacyId: missing.legacyId,
          importBatchId: batch.id,
          sourceMetadataJson: missing.sourceMetadataJson,
        });
      } catch {
        // A database failure is already represented in the batch summary; continue with other files.
      }
    }

    for (const candidate of scan.candidates) {
      try {
        await this.importCandidate(candidate, batch.id, assets);
        summary.imported += 1;
      } catch (error) {
        summary.failed += 1;
        const message = `${candidate.relativePath}: ${formatError(error)}`;
        summary.errors.push(message);
        await safelyUpsertFailedEntry(migrations, batch.id, candidate.relativePath, message, candidate.sourceMetadataJson);
        try {
          assets.upsertLegacyAssetRef({
            sourceRoot: path.resolve(this.options.sourceRoot),
            relativePath: candidate.relativePath,
            legacyId: candidate.legacyId,
            importBatchId: batch.id,
            sourceMetadataJson: candidate.sourceMetadataJson,
          });
        } catch {
          // A database failure is already represented in the batch summary; continue with other files.
        }
      }
    }

    migrations.finishBatch(batch.id, {
      status: summary.failed > 0 ? 'failed' : 'completed',
      counts: { total: summary.scanned + scan.errors.length, imported: summary.imported, failed: summary.failed },
    });
    return summary;
  }

  private async importCandidate(candidate: LegacyCandidate, batchId: string, assets: AssetsRepository): Promise<{ deduplicated: boolean }> {
    const bytes = await fs.promises.readFile(candidate.absolutePath);
    const storeName = candidate.relativePath.replace(/\.jpeg$/i, '.jpg');
    const stored = await this.options.store.put(bytes, storeName);
    let asset = assets.findBySha256(stored.sha256);
    if (!asset) {
      asset = assets.create({
        kind: this.options.assetKind ?? 'reference',
        source: this.options.source ?? 'legacy-comfyui',
        sha256: stored.sha256,
        mime: stored.mime,
        extension: stored.extension,
        byteSize: stored.byteSize,
        width: stored.width,
        height: stored.height,
        storageKey: stored.storageKey,
        metadataStatus: candidate.metadataStatus,
      });
    } else if (candidate.metadataStatus === 'parsed' && asset.metadataStatus === 'pending') {
      assets.updateMetadataStatus(asset.id, 'parsed');
    }

    assets.upsertVariant({
      assetId: asset.id,
      variantKind: candidate.variantKind,
      objectKey: stored.storageKey,
      objectSha256: stored.sha256,
      objectPath: stored.storageKey,
    });
    if (candidate.sourceMetadataJson) {
      assets.upsertMetadata({
        assetId: asset.id,
        version: 1,
        dataJson: candidate.sourceMetadataJson,
        source: 'legacy-comfyui',
        confirmation: 'unreviewed',
      });
    }
    assets.upsertLegacyAssetRef({
      sourceRoot: path.resolve(this.options.sourceRoot),
      relativePath: candidate.relativePath,
      legacyId: candidate.legacyId,
      assetId: asset.id,
      importBatchId: batchId,
      sourceMetadataJson: candidate.sourceMetadataJson,
    });
    new MigrationsRepository(this.options.database).upsertEntry(batchId, {
      relativePath: candidate.relativePath,
      status: 'imported',
      assetId: asset.id,
      sourceMetadataJson: candidate.sourceMetadataJson,
    });
    return { deduplicated: stored.deduplicated };
  }
}

export async function migrateLegacy(options: LegacyImportOptions): Promise<LegacyImportSummary> {
  return new LegacyImporter(options).run();
}

async function upsertFailedEntry(
  migrations: MigrationsRepository,
  batchId: string,
  relativePath: string,
  message: string,
  sourceMetadataJson?: string | null,
): Promise<void> {
  migrations.upsertEntry(batchId, {
    relativePath: relativePath || '.',
    status: 'failed',
    errorMessage: message,
    sourceMetadataJson,
  });
}

async function safelyUpsertFailedEntry(
  migrations: MigrationsRepository,
  batchId: string,
  relativePath: string,
  message: string,
  sourceMetadataJson?: string | null,
): Promise<void> {
  try {
    await upsertFailedEntry(migrations, batchId, relativePath, message, sourceMetadataJson);
  } catch {
    // Keep processing independent candidates when the database is unavailable.
  }
}

function formatScanError(error: LegacyScanError): string {
  return `${error.path}: ${error.message}`;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
