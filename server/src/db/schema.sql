PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_objects (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reference', 'wardrobe', 'generated')),
  source TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  extension TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  storage_key TEXT NOT NULL UNIQUE,
  metadata_status TEXT NOT NULL CHECK (metadata_status IN ('pending', 'parsed', 'confirmed', 'failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS asset_variants (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES asset_objects(id) ON DELETE CASCADE,
  variant_kind TEXT NOT NULL CHECK (length(variant_kind) > 0),
  object_key TEXT NOT NULL CHECK (length(object_key) > 0),
  object_sha256 TEXT NOT NULL CHECK (length(object_sha256) = 64 AND object_sha256 NOT GLOB '*[^0-9A-Fa-f]*'),
  object_path TEXT NOT NULL CHECK (length(object_path) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (asset_id, variant_kind)
);

CREATE TABLE IF NOT EXISTS asset_metadata (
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

CREATE TABLE IF NOT EXISTS migration_batches (
  id TEXT PRIMARY KEY NOT NULL,
  source_root TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS migration_entries (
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

CREATE TABLE IF NOT EXISTS legacy_asset_refs (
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

CREATE TABLE IF NOT EXISTS wardrobe_items (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS wardrobe_item_versions (
  id TEXT PRIMARY KEY NOT NULL,
  wardrobe_item_id TEXT NOT NULL REFERENCES wardrobe_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (wardrobe_item_id, version)
);

CREATE TABLE IF NOT EXISTS outfits (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS outfit_versions (
  id TEXT PRIMARY KEY NOT NULL,
  outfit_id TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (outfit_id, version)
);

CREATE TABLE IF NOT EXISTS outfit_version_members (
  id TEXT PRIMARY KEY NOT NULL,
  outfit_version_id TEXT NOT NULL REFERENCES outfit_versions(id) ON DELETE CASCADE,
  wardrobe_item_version_id TEXT NOT NULL REFERENCES wardrobe_item_versions(id) ON DELETE RESTRICT,
  slot TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (outfit_version_id, slot),
  UNIQUE (outfit_version_id, wardrobe_item_version_id)
);

CREATE TABLE IF NOT EXISTS render_recipes (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  recipe_json TEXT NOT NULL CHECK (json_valid(recipe_json)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS render_recipe_inputs (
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

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS comfy_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  external_job_id TEXT UNIQUE,
  status TEXT NOT NULL,
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS results (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  comfy_job_id TEXT REFERENCES comfy_jobs(id) ON DELETE SET NULL,
  asset_id TEXT REFERENCES asset_objects(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_asset_variants_asset_id ON asset_variants(asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_metadata_asset_id ON asset_metadata(asset_id);
CREATE INDEX IF NOT EXISTS idx_migration_entries_batch_id ON migration_entries(batch_id);
CREATE INDEX IF NOT EXISTS idx_legacy_asset_refs_asset_id ON legacy_asset_refs(asset_id);
CREATE INDEX IF NOT EXISTS idx_results_task_id ON results(task_id);
