import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { WardrobeRepository } from '../wardrobe/wardrobeRepository.js';
import { LegacyImporter, type LegacyImportSummary } from './legacyImporter.js';

export type BuiltinSeedOptions = {
  sourceRoot: string;
  database: SqliteDatabase;
  store: ContentAddressedStore;
  dryRun?: boolean;
};

export type BuiltinSeedSummary = {
  dryRun: boolean;
  scanned: number;
  imported: number;
  failed: number;
  missing: number;
  wardrobeItems: number;
  outfits: number;
  outfitMembers: number;
  metadataRecords: number;
  errors: string[];
};

type JsonObject = Record<string, unknown>;
type Costume = JsonObject & { id: string; relativePath: string };
type WardrobeSeed = { id: string; assetId: string; versionId: string; name: string; tags: string[]; searchable: string };
type Outfit = { id: string; name: string; tags: string; raw: JsonObject };
type BuiltinRecord = { id: string; assetId: string | null; metadata: JsonObject };

const COSTUME_FILES = ['data/costume-zh.json', 'data/costume.json'];
const POSE_FILE_NAMES = new Set(['pose.json', 'pose-zh.json']);
const ACTION_FILE_PATTERN = /actions?[-_].*\.json$|^actions?\.json$/i;

export async function seedBuiltins(options: BuiltinSeedOptions): Promise<BuiltinSeedSummary> {
  const root = path.resolve(options.sourceRoot);
  const legacy = await new LegacyImporter({
    sourceRoot: root,
    database: options.database,
    store: options.store,
    dryRun: options.dryRun,
    source: 'builtin',
  }).run({ dryRun: options.dryRun });
  const summary: BuiltinSeedSummary = {
    dryRun: options.dryRun ?? false,
    scanned: legacy.scanned,
    imported: legacy.imported,
    failed: legacy.failed,
    missing: legacy.missing,
    wardrobeItems: 0,
    outfits: 0,
    outfitMembers: 0,
    metadataRecords: 0,
    errors: [...legacy.errors],
  };

  const costumes = await readCostumes(root, summary.errors);
  const posesAndActions = await readPosesAndActions(root, summary.errors);
  if (options.dryRun) {
    summary.wardrobeItems = costumes.length;
    summary.outfits = (await readOutfits(root, summary.errors)).length;
    summary.outfitMembers = summary.outfits > 0 && costumes.length > 0 ? summary.outfits : 0;
    summary.metadataRecords = costumes.length + posesAndActions.length;
    return summary;
  }

  const assets = new AssetsRepository(options.database);
  const wardrobe = new WardrobeRepository(options.database);
  const wardrobeSeeds = new Map<string, WardrobeSeed>();
  const sourceRoot = path.resolve(root);
  const legacyRefs = assets.listLegacyAssetRefs(sourceRoot);

  for (const costume of costumes) {
    const reference = legacyRefs.find((entry) => entry.relativePath === costume.relativePath);
    if (!reference?.assetId) {
      summary.failed += 1;
      summary.errors.push(`costume ${costume.id}: imported asset was not found for ${costume.relativePath}`);
      continue;
    }
    const asset = assets.findById(reference.assetId);
    if (!asset) {
      summary.failed += 1;
      summary.errors.push(`costume ${costume.id}: asset ${reference.assetId} was not found`);
      continue;
    }
    if (asset.kind !== 'wardrobe') assets.updateKind(asset.id, 'wardrobe');
    assets.upsertMetadata({
      assetId: asset.id,
      version: 1,
      dataJson: JSON.stringify(costume),
      source: 'builtin-costume',
      confirmation: 'unreviewed',
    });
    const slug = `builtin-costume-${slugify(costume.id)}`;
    const name = stringValue(costume['服装名称']) ?? stringValue(costume.jp) ?? costume.id;
    const tags = arrayStrings(costume['标签']) ?? splitTags(costume['关键词'] ?? costume.tags);
    let item = wardrobe.findItemBySlug(slug);
    let version = item ? wardrobe.findCurrentVersion(item.id) : undefined;
    if (!item) {
      const created = wardrobe.createItemWithVersion(slug, asset.id, {
        name,
        category: 'other',
        status: 'confirmed',
        tags,
        attributes: { source: 'builtin-costume', sourceId: costume.id },
        assetId: asset.id,
      });
      item = created.item;
      version = created.version;
      summary.wardrobeItems += 1;
    } else if (!version) {
      version = wardrobe.createVersion(item.id, asset.id, {
        name,
        category: 'other',
        status: 'confirmed',
        tags,
        attributes: { source: 'builtin-costume', sourceId: costume.id },
        assetId: asset.id,
      });
    }
    if (version) {
      wardrobeSeeds.set(costume.id, { id: costume.id, assetId: asset.id, versionId: version.id, name, tags, searchable: `${name} ${tags.join(' ')}`.toLowerCase() });
    }
    upsertBuiltinRecord(options.database, 'costume', costume.id, asset.id, costume);
    summary.metadataRecords += 1;
  }

  const outfits = await readOutfits(root, summary.errors);
  const outfitVersions = new Map<string, string>();
  for (const outfit of outfits) {
    const prior = findBuiltinRecord(options.database, 'outfit', outfit.id);
    let outfitId: string;
    let versionId: string;
    if (prior) {
      outfitId = stringValue(prior.metadata.outfitId) ?? '';
      versionId = stringValue(prior.metadata.versionId) ?? '';
    } else {
      outfitId = randomUUID();
      versionId = randomUUID();
      options.database.prepare('INSERT INTO outfits (id, name) VALUES (?, ?)').run(outfitId, outfit.name);
      options.database.prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json) VALUES (?, ?, 1, ?)').run(
        versionId,
        outfitId,
        JSON.stringify({ source: 'builtin-outfits-public', sourceId: outfit.id, name: outfit.name, tags: outfit.tags, raw: outfit.raw }),
      );
      upsertBuiltinRecord(options.database, 'outfit', outfit.id, null, { sourceId: outfit.id, outfitId, versionId, ...outfit.raw });
      summary.outfits += 1;
      summary.metadataRecords += 1;
    }
    if (!outfitId || !versionId) continue;
    outfitVersions.set(outfit.id, versionId);
    const member = chooseWardrobeMember(outfit, wardrobeSeeds);
    if (member) {
      const existing = options.database.prepare('SELECT id FROM outfit_version_members WHERE outfit_version_id = ? LIMIT 1').get(versionId) as { id: string } | undefined;
      if (!existing) {
        options.database.prepare(
          'INSERT INTO outfit_version_members (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json) VALUES (?, ?, ?, ?, ?)',
        ).run(randomUUID(), versionId, member.versionId, 'primary', JSON.stringify({ source: 'builtin-outfits-public', sourceId: outfit.id, wardrobeItemId: member.id }));
        summary.outfitMembers += 1;
      }
    }
  }

  for (const record of posesAndActions) {
    const relativePath = findRecordPath(record.raw);
    const assetRef = relativePath ? legacyRefs.find((entry) => entry.relativePath === relativePath) : undefined;
    upsertBuiltinRecord(options.database, record.kind, record.key, assetRef?.assetId ?? null, record.raw);
    summary.metadataRecords += 1;
  }
  return summary;
}

export async function seedBuiltinData(options: BuiltinSeedOptions): Promise<BuiltinSeedSummary> {
  return seedBuiltins(options);
}

async function readCostumes(root: string, errors: string[]): Promise<Costume[]> {
  for (const relative of COSTUME_FILES) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) continue;
    const value = await readJson(file, errors);
    if (!Array.isArray(value)) continue;
    return value.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const object = entry as JsonObject;
      const id = stringValue(object.id);
      if (!id) return [];
      const relativePath = firstPath(object, ['预览图', '原图', '画像', 'img', 'image', 'preview']);
      return relativePath ? [{ ...object, id, relativePath }] : [];
    });
  }
  return [];
}

async function readOutfits(root: string, errors: string[]): Promise<Outfit[]> {
  const value = await readJson(path.join(root, 'data/charadb/outfits-public.json'), errors);
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const raw = entry as JsonObject;
    const id = stringValue(raw.id);
    if (!id) return [];
    return [{ id, name: stringValue(raw.jp) ?? stringValue(raw.name) ?? id, tags: stringValue(raw.tags) ?? '', raw }];
  });
}

async function readPosesAndActions(root: string, errors: string[]): Promise<Array<{ kind: string; key: string; raw: JsonObject }>> {
  const files = new Set<string>();
  const dataRoot = path.join(root, 'data');
  if (fs.existsSync(dataRoot)) {
    for (const file of await walkJson(dataRoot)) {
      const base = path.basename(file);
      if (POSE_FILE_NAMES.has(base) || ACTION_FILE_PATTERN.test(base)) files.add(file);
    }
  }
  const output: Array<{ kind: string; key: string; raw: JsonObject }> = [];
  for (const file of files) {
    const value = await readJson(file, errors);
    if (!Array.isArray(value)) continue;
    const kind = /action/i.test(path.basename(file)) ? 'action' : 'pose';
    for (const entry of value) {
      if (!entry || typeof entry !== 'object') continue;
      const raw = entry as JsonObject;
      const id = stringValue(raw.id);
      if (id) output.push({ kind, key: `${path.basename(file)}:${id}`, raw });
    }
  }
  return output;
}

async function walkJson(directory: string): Promise<string[]> {
  const output: string[] = [];
  for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === '.data' || entry.name === 'node_modules') continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walkJson(file));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) output.push(file);
  }
  return output;
}

async function readJson(file: string, errors: string[]): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function upsertBuiltinRecord(database: SqliteDatabase, kind: string, sourceKey: string, assetId: string | null, metadata: JsonObject): BuiltinRecord {
  const id = randomUUID();
  const data = JSON.stringify(metadata);
  database.prepare(
    `INSERT INTO builtin_records (id, kind, source_key, asset_id, metadata_json) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(kind, source_key) DO UPDATE SET asset_id = excluded.asset_id, metadata_json = excluded.metadata_json`,
  ).run(id, kind, sourceKey, assetId, data);
  const row = database.prepare('SELECT id, asset_id, metadata_json FROM builtin_records WHERE kind = ? AND source_key = ?').get(kind, sourceKey) as { id: string; asset_id: string | null; metadata_json: string };
  return { id: row.id, assetId: row.asset_id, metadata: JSON.parse(row.metadata_json) as JsonObject };
}

function findBuiltinRecord(database: SqliteDatabase, kind: string, sourceKey: string): BuiltinRecord | undefined {
  const row = database.prepare('SELECT id, asset_id, metadata_json FROM builtin_records WHERE kind = ? AND source_key = ?').get(kind, sourceKey) as { id: string; asset_id: string | null; metadata_json: string } | undefined;
  return row ? { id: row.id, assetId: row.asset_id, metadata: JSON.parse(row.metadata_json) as JsonObject } : undefined;
}

function chooseWardrobeMember(outfit: Outfit, items: Map<string, WardrobeSeed>): WardrobeSeed | undefined {
  if (!items.size) return undefined;
  const tokens = tokenize(outfit.tags);
  let best: WardrobeSeed | undefined;
  let bestScore = -1;
  for (const item of items.values()) {
    const score = [...tokens].filter((token) => item.searchable.includes(token)).length;
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

function findRecordPath(raw: JsonObject): string | undefined {
  return firstPath(raw, ['原图', '画像', 'img', 'image', 'preview', '缩略图', 'サムネ']);
}

function firstPath(object: JsonObject, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = stringValue(object[key]);
    if (value) return value.replaceAll('\\', '/').replace(/^\.\//, '');
  }
  return undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function arrayStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => stringValue(entry) ? [String(entry).trim()] : []);
}

function splitTags(value: unknown): string[] {
  return stringValue(value)?.split(/[,，\s]+/).filter(Boolean) ?? [];
}

function tokenize(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((entry) => entry.length > 1);
}

function slugify(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || `item-${Buffer.from(value).toString('hex').slice(0, 16)}`;
}

export function formatBuiltinSummary(summary: BuiltinSeedSummary): string {
  return JSON.stringify(summary);
}

export type LegacySummary = LegacyImportSummary;
