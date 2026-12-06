import fs from 'node:fs';
import type { SqliteDatabase } from './database.js';

export type SchemaMigrationDefinition = {
  version: number;
  name: string;
  sql: string;
};

export type AppliedSchemaMigration = {
  version: number;
  name: string;
  appliedAt: string;
};

const initialSchemaSql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

const builtinRecordsSchemaSql = `
CREATE TABLE IF NOT EXISTS builtin_records (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (kind, source_key)
);
CREATE INDEX IF NOT EXISTS idx_builtin_records_asset_id ON builtin_records(asset_id);
`;

const hardeningSchemaSql = `
DROP TRIGGER IF EXISTS results_comfy_job_task_match_insert;
DROP TRIGGER IF EXISTS results_comfy_job_task_match_update;

CREATE TABLE asset_objects_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reference', 'wardrobe', 'generated')),
  source TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9A-Fa-f]*'),
  mime TEXT NOT NULL,
  extension TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  storage_key TEXT NOT NULL UNIQUE CHECK (
    length(trim(storage_key)) > 0
    AND storage_key NOT GLOB '/*'
    AND storage_key NOT GLOB '[A-Za-z]:/*'
    AND storage_key NOT GLOB '[A-Za-z]:\\*'
    AND storage_key NOT GLOB '\\*'
    AND storage_key <> '..'
    AND storage_key NOT GLOB '../*'
    AND storage_key NOT GLOB '*\\..\\*'
    AND storage_key NOT GLOB '*/../*'
    AND storage_key NOT GLOB '*/..'
    AND storage_key NOT GLOB '*\\..'
  ),
  metadata_status TEXT NOT NULL CHECK (metadata_status IN ('pending', 'parsed', 'confirmed', 'failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO asset_objects_v2
  (id, kind, source, sha256, mime, extension, byte_size, width, height, storage_key, metadata_status, created_at)
SELECT id, kind, source, sha256, mime, extension, byte_size, width, height, storage_key, metadata_status, created_at
FROM asset_objects;
DROP TABLE asset_objects;
ALTER TABLE asset_objects_v2 RENAME TO asset_objects;

CREATE TABLE asset_variants_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES asset_objects(id) ON DELETE CASCADE,
  variant_kind TEXT NOT NULL CHECK (length(variant_kind) > 0),
  object_key TEXT NOT NULL CHECK (length(object_key) > 0),
  object_sha256 TEXT NOT NULL CHECK (length(object_sha256) = 64 AND object_sha256 NOT GLOB '*[^0-9A-Fa-f]*'),
  object_path TEXT NOT NULL CHECK (length(object_path) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (asset_id, variant_kind)
);
INSERT INTO asset_variants_v2 (id, asset_id, variant_kind, object_key, object_sha256, object_path, created_at)
SELECT id, asset_id, variant_kind, object_key, object_sha256, object_path, created_at
FROM asset_variants;
DROP TABLE asset_variants;
ALTER TABLE asset_variants_v2 RENAME TO asset_variants;

CREATE TABLE asset_metadata_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES asset_objects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  data_json TEXT NOT NULL CHECK (json_valid(data_json)),
  source TEXT NOT NULL,
  confirmation TEXT,
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (asset_id, version)
);
INSERT INTO asset_metadata_v2 (id, asset_id, version, data_json, source, confirmation, confirmed_at, created_at)
SELECT id, asset_id, version, data_json, source, confirmation, confirmed_at, created_at
FROM asset_metadata;
DROP TABLE asset_metadata;
ALTER TABLE asset_metadata_v2 RENAME TO asset_metadata;

ALTER TABLE migration_batches ADD COLUMN total_count INTEGER NOT NULL DEFAULT 0 CHECK (total_count >= 0);
ALTER TABLE migration_batches ADD COLUMN imported_count INTEGER NOT NULL DEFAULT 0 CHECK (imported_count >= 0);
ALTER TABLE migration_batches ADD COLUMN failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0);

CREATE TABLE migration_entries_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES migration_batches(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  status TEXT NOT NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  error_message TEXT,
  source_metadata_json TEXT CHECK (source_metadata_json IS NULL OR json_valid(source_metadata_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (batch_id, relative_path)
);
INSERT INTO migration_entries_v2
  (id, batch_id, relative_path, status, asset_id, error_message, source_metadata_json, created_at)
SELECT id, batch_id, relative_path, status, asset_id, error_message, source_metadata_json, created_at
FROM migration_entries;
DROP TABLE migration_entries;
ALTER TABLE migration_entries_v2 RENAME TO migration_entries;

CREATE TABLE legacy_asset_refs_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  source_root TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  legacy_id TEXT NOT NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  import_batch_id TEXT REFERENCES migration_batches(id) ON DELETE SET NULL,
  source_metadata_json TEXT CHECK (source_metadata_json IS NULL OR json_valid(source_metadata_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source_root, relative_path, legacy_id)
);
INSERT INTO legacy_asset_refs_v2
  (id, source_root, relative_path, legacy_id, asset_id, import_batch_id, source_metadata_json, created_at)
SELECT id, source_root, relative_path, legacy_id, asset_id, import_batch_id, source_metadata_json, created_at
FROM legacy_asset_refs;
DROP TABLE legacy_asset_refs;
ALTER TABLE legacy_asset_refs_v2 RENAME TO legacy_asset_refs;

CREATE TABLE wardrobe_item_versions_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  wardrobe_item_id TEXT NOT NULL REFERENCES wardrobe_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (wardrobe_item_id, version)
);
INSERT INTO wardrobe_item_versions_v2 (id, wardrobe_item_id, version, asset_id, snapshot_json, created_at)
SELECT id, wardrobe_item_id, version, asset_id, snapshot_json, created_at
FROM wardrobe_item_versions;
DROP TABLE wardrobe_item_versions;
ALTER TABLE wardrobe_item_versions_v2 RENAME TO wardrobe_item_versions;

CREATE TABLE outfit_versions_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  outfit_id TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (outfit_id, version)
);
INSERT INTO outfit_versions_v2 (id, outfit_id, version, snapshot_json, created_at)
SELECT id, outfit_id, version, snapshot_json, created_at
FROM outfit_versions;
DROP TABLE outfit_versions;
ALTER TABLE outfit_versions_v2 RENAME TO outfit_versions;

CREATE TABLE outfit_version_members_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  outfit_version_id TEXT NOT NULL REFERENCES outfit_versions(id) ON DELETE CASCADE,
  wardrobe_item_version_id TEXT NOT NULL REFERENCES wardrobe_item_versions(id) ON DELETE RESTRICT,
  slot TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (outfit_version_id, slot),
  UNIQUE (outfit_version_id, wardrobe_item_version_id)
);
INSERT INTO outfit_version_members_v2
  (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at)
SELECT id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at
FROM outfit_version_members;
DROP TABLE outfit_version_members;
ALTER TABLE outfit_version_members_v2 RENAME TO outfit_version_members;

CREATE TABLE render_recipes_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  recipe_json TEXT NOT NULL CHECK (json_valid(recipe_json)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (name, version)
);
INSERT INTO render_recipes_v2 (id, name, version, recipe_json, snapshot_json, created_at)
SELECT id, name, version, recipe_json, snapshot_json, created_at
FROM render_recipes;
DROP TABLE render_recipes;
ALTER TABLE render_recipes_v2 RENAME TO render_recipes;

CREATE TABLE render_recipe_inputs_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  render_recipe_id TEXT NOT NULL REFERENCES render_recipes(id) ON DELETE CASCADE,
  input_kind TEXT NOT NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  wardrobe_item_version_id TEXT REFERENCES wardrobe_item_versions(id) ON DELETE SET NULL,
  outfit_version_id TEXT REFERENCES outfit_versions(id) ON DELETE SET NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  position INTEGER NOT NULL CHECK (position >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (render_recipe_id, position)
);
INSERT INTO render_recipe_inputs_v2
  (id, render_recipe_id, input_kind, asset_id, wardrobe_item_version_id, outfit_version_id, snapshot_json, position, created_at)
SELECT id, render_recipe_id, input_kind, asset_id, wardrobe_item_version_id, outfit_version_id, snapshot_json, position, created_at
FROM render_recipe_inputs;
DROP TABLE render_recipe_inputs;
ALTER TABLE render_recipe_inputs_v2 RENAME TO render_recipe_inputs;

CREATE TABLE tasks_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO tasks_v2 (id, kind, status, snapshot_json, created_at)
SELECT id, kind, status, snapshot_json, created_at FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v2 RENAME TO tasks;

CREATE TABLE comfy_jobs_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  external_job_id TEXT UNIQUE,
  status TEXT NOT NULL,
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO comfy_jobs_v2 (id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at)
SELECT id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at FROM comfy_jobs;
DROP TABLE comfy_jobs;
ALTER TABLE comfy_jobs_v2 RENAME TO comfy_jobs;

CREATE TABLE results_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  comfy_job_id TEXT REFERENCES comfy_jobs(id) ON DELETE SET NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO results_v2 (id, task_id, comfy_job_id, asset_id, status, snapshot_json, created_at)
SELECT id, task_id, comfy_job_id, asset_id, status, snapshot_json, created_at FROM results;
DROP TABLE results;
ALTER TABLE results_v2 RENAME TO results;

CREATE INDEX IF NOT EXISTS idx_asset_variants_asset_id ON asset_variants(asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_metadata_asset_id ON asset_metadata(asset_id);
CREATE INDEX IF NOT EXISTS idx_migration_entries_batch_id ON migration_entries(batch_id);
CREATE INDEX IF NOT EXISTS idx_legacy_asset_refs_asset_id ON legacy_asset_refs(asset_id);
CREATE INDEX IF NOT EXISTS idx_results_task_id ON results(task_id);
`;

const renderPersistenceSchemaSql = `
CREATE TABLE tasks_v5 (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'completed')),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE comfy_jobs_v5 (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks_v5(id) ON DELETE CASCADE,
  external_job_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'completed')),
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (task_id, id)
);

CREATE TABLE results_v5 (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks_v5(id) ON DELETE CASCADE,
  comfy_job_id TEXT REFERENCES comfy_jobs_v5(id) ON DELETE SET NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  output_key TEXT,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'completed')),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO tasks_v5 (id, kind, status, snapshot_json, idempotency_key, created_at)
SELECT id, kind, status, snapshot_json, idempotency_key, created_at FROM tasks;
INSERT INTO comfy_jobs_v5 (id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at)
SELECT id, task_id, external_job_id, status, workflow_json, snapshot_json, created_at FROM comfy_jobs;
INSERT INTO results_v5 (id, task_id, comfy_job_id, asset_id, output_key, idempotency_key, status, snapshot_json, created_at)
SELECT id, task_id, comfy_job_id, asset_id, output_key, idempotency_key, status, snapshot_json, created_at FROM results;

DROP TABLE results;
DROP TABLE comfy_jobs;
DROP TABLE tasks;
ALTER TABLE tasks_v5 RENAME TO tasks;
ALTER TABLE comfy_jobs_v5 RENAME TO comfy_jobs;
ALTER TABLE results_v5 RENAME TO results;

CREATE UNIQUE INDEX idx_tasks_idempotency_key ON tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX idx_results_task_output_key ON results(task_id, output_key) WHERE output_key IS NOT NULL;
CREATE UNIQUE INDEX idx_results_idempotency_key ON results(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_results_task_id ON results(task_id);

CREATE TRIGGER results_comfy_job_task_match_insert
BEFORE INSERT ON results
WHEN NEW.comfy_job_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM comfy_jobs
    WHERE id = NEW.comfy_job_id AND task_id = NEW.task_id
  )
BEGIN
  SELECT RAISE(ABORT, 'result Comfy job belongs to a different task');
END;

CREATE TRIGGER results_comfy_job_task_match_update
BEFORE UPDATE OF task_id, comfy_job_id ON results
WHEN NEW.comfy_job_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM comfy_jobs
    WHERE id = NEW.comfy_job_id AND task_id = NEW.task_id
  )
BEGIN
  SELECT RAISE(ABORT, 'result Comfy job belongs to a different task');
END;
`;

const renderStatuses = "'pending', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'completed'";

function assertRenderPersistenceDataCompatible(database: SqliteDatabase): void {
  const invalidTask = database.prepare(`SELECT id FROM tasks WHERE status NOT IN (${renderStatuses}) LIMIT 1`).get() as { id: string } | undefined;
  if (invalidTask) throw new Error(`Cannot harden render task statuses: task ${invalidTask.id} has an unsupported status`);
  const invalidJob = database.prepare(`SELECT id FROM comfy_jobs WHERE status NOT IN (${renderStatuses}) LIMIT 1`).get() as { id: string } | undefined;
  if (invalidJob) throw new Error(`Cannot harden Comfy job statuses: job ${invalidJob.id} has an unsupported status`);
  const invalidResult = database.prepare(`SELECT id FROM results WHERE status NOT IN (${renderStatuses}) LIMIT 1`).get() as { id: string } | undefined;
  if (invalidResult) throw new Error(`Cannot harden result statuses: result ${invalidResult.id} has an unsupported status`);
  const orphanedResult = database.prepare(`
    SELECT results.id
    FROM results
    LEFT JOIN comfy_jobs ON comfy_jobs.id = results.comfy_job_id
    WHERE results.comfy_job_id IS NOT NULL AND comfy_jobs.id IS NULL
    LIMIT 1
  `).get() as { id: string } | undefined;
  if (orphanedResult) throw new Error(`Cannot harden result task ownership: result ${orphanedResult.id} references a missing Comfy job`);
  const mismatchedResult = database.prepare(`
    SELECT results.id
    FROM results
    JOIN comfy_jobs ON comfy_jobs.id = results.comfy_job_id
    WHERE results.comfy_job_id IS NOT NULL AND results.task_id <> comfy_jobs.task_id
    LIMIT 1
  `).get() as { id: string } | undefined;
  if (mismatchedResult) throw new Error(`Cannot harden result task ownership: result ${mismatchedResult.id} references a Comfy job for another task`);
}

const wardrobeCategoriesAndMetadataSql = `
CREATE TABLE IF NOT EXISTS wardrobe_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  legacy_key TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO wardrobe_categories (id, name, legacy_key, sort_order, is_builtin) VALUES
  ('cat-outerwear', '外套', 'outerwear', 10, 1),
  ('cat-upper', '上衣', 'upper', 20, 1),
  ('cat-inner', '内搭', 'inner', 30, 1),
  ('cat-underwear', '内衣', 'underwear', 35, 1),
  ('cat-lower', '下装', 'lower', 40, 1),
  ('cat-onepiece', '连衣裙', 'onepiece', 50, 1),
  ('cat-socks', '袜饰', 'socks', 60, 1),
  ('cat-shoes', '鞋履', 'shoes', 70, 1),
  ('cat-bag', '包袋', 'bag', 80, 1),
  ('cat-hat', '帽子', 'hat', 90, 1),
  ('cat-accessory', '配饰', 'accessory', 100, 1),
  ('cat-other', '其他', 'other', 999, 1);

ALTER TABLE wardrobe_items ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
ALTER TABLE wardrobe_items ADD COLUMN wear_count INTEGER NOT NULL DEFAULT 0 CHECK (wear_count >= 0);
ALTER TABLE wardrobe_items ADD COLUMN last_worn_at TEXT;
ALTER TABLE wardrobe_items ADD COLUMN wear_status TEXT NOT NULL DEFAULT '可穿' CHECK (wear_status IN ('可穿', '在洗', '待熨'));
ALTER TABLE wardrobe_items ADD COLUMN season TEXT NOT NULL DEFAULT '四季' CHECK (season IN ('春秋', '夏季', '冬季', '四季'));
ALTER TABLE wardrobe_items ADD COLUMN color_hex TEXT NOT NULL DEFAULT '#DDD5C7';
ALTER TABLE wardrobe_items ADD COLUMN color_name TEXT NOT NULL DEFAULT '自然中性';
ALTER TABLE wardrobe_items ADD COLUMN size TEXT NOT NULL DEFAULT 'M';
ALTER TABLE wardrobe_items ADD COLUMN material TEXT NOT NULL DEFAULT '';
ALTER TABLE wardrobe_items ADD COLUMN archived_at TEXT;

ALTER TABLE outfits ADD COLUMN scene TEXT NOT NULL DEFAULT '日常通勤';
ALTER TABLE outfits ADD COLUMN season TEXT NOT NULL DEFAULT '春秋';
ALTER TABLE outfits ADD COLUMN temp_range TEXT NOT NULL DEFAULT '18°C – 24°C';
ALTER TABLE outfits ADD COLUMN style_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(style_tags_json));
ALTER TABLE outfits ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE outfits ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
ALTER TABLE outfits ADD COLUMN wear_count INTEGER NOT NULL DEFAULT 0 CHECK (wear_count >= 0);
ALTER TABLE outfits ADD COLUMN last_worn_date TEXT;
ALTER TABLE outfits ADD COLUMN try_on_asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL;
ALTER TABLE outfits ADD COLUMN try_on_result_id TEXT REFERENCES results(id) ON DELETE SET NULL;
ALTER TABLE outfits ADD COLUMN try_on_meta_json TEXT CHECK (try_on_meta_json IS NULL OR json_valid(try_on_meta_json));
ALTER TABLE outfits ADD COLUMN updated_at TEXT;
ALTER TABLE outfits ADD COLUMN deleted_at TEXT;

ALTER TABLE outfit_versions ADD COLUMN canonical_asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL;

ALTER TABLE tasks ADD COLUMN outfit_id TEXT REFERENCES outfits(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN quality TEXT NOT NULL DEFAULT 'standard' CHECK (quality IN ('fast', 'standard', 'hd'));
ALTER TABLE tasks ADD COLUMN credit_cost INTEGER NOT NULL DEFAULT 0 CHECK (credit_cost >= 0);
`;

const atelierHubTablesSql = `
CREATE TABLE IF NOT EXISTS inspirations (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  outfit_id TEXT REFERENCES outfits(id) ON DELETE SET NULL,
  outfit_version_id TEXT REFERENCES outfit_versions(id) ON DELETE SET NULL,
  result_id TEXT REFERENCES results(id) ON DELETE SET NULL,
  asset_id TEXT NOT NULL REFERENCES asset_objects(id) ON DELETE CASCADE,
  scene TEXT NOT NULL DEFAULT '日常通勤',
  date TEXT NOT NULL,
  calendar_day INTEGER,
  item_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(item_ids_json)),
  pose_label TEXT NOT NULL DEFAULT '',
  portrait_label TEXT NOT NULL DEFAULT '',
  quality TEXT NOT NULL DEFAULT '标准画质',
  seed TEXT NOT NULL DEFAULT '',
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_inspirations_outfit_id ON inspirations(outfit_id);
CREATE INDEX IF NOT EXISTS idx_inspirations_date ON inspirations(date);

CREATE TABLE IF NOT EXISTS calendar_records (
  date TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  item_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(item_ids_json)),
  outfit_id TEXT REFERENCES outfits(id) ON DELETE SET NULL,
  inspiration_id TEXT REFERENCES inspirations(id) ON DELETE SET NULL,
  try_on_asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  weather TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS user_references (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('poses', 'costumes', 'portraits')),
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  asset_id TEXT NOT NULL REFERENCES asset_objects(id) ON DELETE CASCADE,
  item_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(item_ids_json)),
  pose_style TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_user_references_kind ON user_references(kind);

CREATE TABLE IF NOT EXISTS reference_favorites (
  ref_key TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('poses', 'costumes', 'portraits')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY NOT NULL,
  week_key TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_week_key ON credit_ledger(week_key);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_task_id ON credit_ledger(task_id);
`;

const searchFtsAndImportSessionsSql = `
CREATE VIRTUAL TABLE IF NOT EXISTS wardrobe_search_fts USING fts5(
  item_id UNINDEXED,
  name,
  category,
  color_name,
  material,
  tags_text,
  tokenize='unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS outfit_search_fts USING fts5(
  outfit_id UNINDEXED,
  name,
  scene,
  temp_range,
  style_tags_text,
  notes,
  member_text,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS import_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'analyzed', 'committed', 'failed')),
  drafts_json TEXT NOT NULL CHECK (json_valid(drafts_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO wardrobe_search_fts (item_id, name, category, color_name, material, tags_text)
SELECT
  wi.id,
  COALESCE(json_extract(wiv.snapshot_json, '$.name'), wi.slug),
  COALESCE(json_extract(wiv.snapshot_json, '$.category'), 'other'),
  wi.color_name,
  wi.material,
  COALESCE((SELECT group_concat(value, ' ') FROM json_each(COALESCE(json_extract(wiv.snapshot_json, '$.tags'), '[]'))), '')
FROM wardrobe_items wi
JOIN wardrobe_item_versions wiv
  ON wiv.wardrobe_item_id = wi.id
 AND wiv.version = (SELECT MAX(v2.version) FROM wardrobe_item_versions v2 WHERE v2.wardrobe_item_id = wi.id)
WHERE wi.status <> 'archived';

INSERT INTO outfit_search_fts (outfit_id, name, scene, temp_range, style_tags_text, notes, member_text)
SELECT
  o.id,
  o.name,
  o.scene,
  o.temp_range,
  COALESCE((SELECT group_concat(value, ' ') FROM json_each(o.style_tags_json)), ''),
  o.notes,
  COALESCE((
    SELECT group_concat(COALESCE(json_extract(ovm.snapshot_json, '$.name'), ''), ' ')
    FROM outfit_version_members ovm
    WHERE ovm.outfit_version_id = ov.id
  ), '')
FROM outfits o
JOIN outfit_versions ov
  ON ov.outfit_id = o.id
 AND ov.version = (SELECT MAX(ov2.version) FROM outfit_versions ov2 WHERE ov2.outfit_id = o.id)
WHERE o.deleted_at IS NULL;
`;

export const SCHEMA_MIGRATIONS: readonly SchemaMigrationDefinition[] = [
  { version: 1, name: 'initial_business_schema', sql: initialSchemaSql },
  { version: 2, name: 'harden_business_schema', sql: hardeningSchemaSql },
  {
    version: 3,
    name: 'wardrobe_item_status',
    sql: "ALTER TABLE wardrobe_items ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))",
  },
  {
    version: 4,
    name: 'render_task_idempotency',
    sql: `
ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_tasks_idempotency_key ON tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE results ADD COLUMN output_key TEXT;
ALTER TABLE results ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_results_task_output_key ON results(task_id, output_key) WHERE output_key IS NOT NULL;
CREATE UNIQUE INDEX idx_results_idempotency_key ON results(idempotency_key) WHERE idempotency_key IS NOT NULL;
    `,
  },
  {
    version: 5,
    name: 'render_persistence_invariants',
    sql: renderPersistenceSchemaSql,
  },
  { version: 6, name: 'builtin_records', sql: builtinRecordsSchemaSql },
  { version: 7, name: 'wardrobe_categories_and_extended_metadata', sql: wardrobeCategoriesAndMetadataSql },
  { version: 8, name: 'atelier_hub_tables', sql: atelierHubTablesSql },
  { version: 9, name: 'search_fts_and_import_sessions', sql: searchFtsAndImportSessionsSql },
];

export function findSchemaMigration(version: number, name?: string): SchemaMigrationDefinition {
  const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === version);
  if (!migration) {
    throw new Error(`Schema migration ${version} has no registered definition`);
  }
  if (name !== undefined && migration.name !== name) {
    throw new Error(`Schema migration ${version} has name ${name}, expected ${migration.name}`);
  }
  return migration;
}

export function applySchemaMigration(
  database: SqliteDatabase,
  migration: SchemaMigrationDefinition,
  appliedAt: string,
): void {
  const foreignKeys = database.pragma('foreign_keys', { simple: true }) as number;
  if (migration.version === 2 || migration.version === 5) {
    database.pragma('foreign_keys = OFF');
  }
  try {
    if (migration.version === 5) assertRenderPersistenceDataCompatible(database);
    const apply = database.transaction(() => {
      database.exec(migration.sql);
      database
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, appliedAt);
    });
    apply();
  } finally {
    database.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
  }
}

export function applySchemaMigrations(database: SqliteDatabase, appliedAt: () => string): void {
  for (const migration of SCHEMA_MIGRATIONS) {
    const existing = database
      .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
      .get(migration.version) as { version: number; name: string } | undefined;
    if (existing) {
      if (existing.name !== migration.name) {
        throw new Error(`Schema migration ${migration.version} has name ${existing.name}, expected ${migration.name}`);
      }
      continue;
    }
    applySchemaMigration(database, migration, appliedAt());
  }
}
