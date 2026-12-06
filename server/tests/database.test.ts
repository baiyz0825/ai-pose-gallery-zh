import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import BetterSqlite3 from 'better-sqlite3';
import { assertUtcIso, createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { MigrationsRepository } from '../src/db/repositories/migrationsRepository.js';
import { WardrobeRepository } from '../src/wardrobe/wardrobeRepository.js';

type TempDatabase = {
  directory: string;
  file: string;
  close: () => void;
};

function createTempDatabase(): TempDatabase {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-pose-gallery-db-'));
  const file = path.join(directory, 'business.sqlite');
  return {
    directory,
    file,
    close: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

function seedFa0509aDatabase(file: string): void {
  const database = new BetterSqlite3(file);
  database.exec(fs.readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
  database
    .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(1, 'initial_business_schema', '2026-01-01T00:00:00.000Z');
  database.close();
}

function seedVersion2Database(file: string): void {
  const database = new BetterSqlite3(file);
  database.exec(fs.readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8'));
  database
    .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(1, 'initial_business_schema', '2026-01-01T00:00:00.000Z');
  database
    .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(2, 'harden_business_schema', '2026-01-01T00:00:01.000Z');
  database.close();
}

test('upgrades a fa0509a version 1 database with the version 2 hardening migration', () => {
  const temp = createTempDatabase();
  try {
    seedFa0509aDatabase(temp.file);
    const database = createDatabase(temp.file);
    assert.deepEqual(
      new MigrationsRepository(database).list(),
      [
        { version: 1, name: 'initial_business_schema' },
        { version: 2, name: 'harden_business_schema' },
        { version: 3, name: 'wardrobe_item_status' },
        { version: 4, name: 'render_task_idempotency' },
        { version: 5, name: 'render_persistence_invariants' },
        { version: 6, name: 'builtin_records' },
        { version: 7, name: 'wardrobe_categories_and_extended_metadata' },
        { version: 8, name: 'atelier_hub_tables' },
        { version: 9, name: 'search_fts_and_import_sessions' },
      ],
    );
    const variantColumns = database.prepare('PRAGMA table_info(asset_variants)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    assert.equal(variantColumns.find((column) => column.name === 'object_key')?.notnull, 1);
    const asset = database
      .prepare(
        `INSERT INTO asset_objects
          (id, kind, source, sha256, mime, extension, byte_size, storage_key, metadata_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
      )
      .get('upgrade-asset', 'reference', 'test', 'a'.repeat(64), 'image/png', 'png', 1, 'assets/a.png', 'pending') as { id: string };
    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO asset_variants
              (id, asset_id, variant_kind, object_key, object_sha256, object_path)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run('upgrade-variant', asset.id, 'original', null, null, null),
      /constraint|NOT NULL/i,
    );
    database.close();
  } finally {
    temp.close();
  }
});

test('upgrades an existing version 2 database with the version 3 wardrobe status migration', () => {
  const temp = createTempDatabase();
  try {
    seedVersion2Database(temp.file);

    const database = createDatabase(temp.file);
    assert.deepEqual(new MigrationsRepository(database).list(), [
      { version: 1, name: 'initial_business_schema' },
      { version: 2, name: 'harden_business_schema' },
      { version: 3, name: 'wardrobe_item_status' },
      { version: 4, name: 'render_task_idempotency' },
      { version: 5, name: 'render_persistence_invariants' },
      { version: 6, name: 'builtin_records' },
      { version: 7, name: 'wardrobe_categories_and_extended_metadata' },
      { version: 8, name: 'atelier_hub_tables' },
      { version: 9, name: 'search_fts_and_import_sessions' },
    ]);
    const statusColumn = (database.prepare('PRAGMA table_info(wardrobe_items)').all() as Array<{ name: string; notnull: number }>).
      find((column) => column.name === 'status');
    assert.equal(statusColumn?.notnull, 1);
    const wardrobe = new WardrobeRepository(database);
    const item = wardrobe.createItem('v2-item', '2026-01-01T00:00:02.000Z');
    assert.equal(item.status, 'active');
    assert.equal(wardrobe.archiveItem(item.id, '2026-01-01T00:00:03.000Z')?.status, 'archived');
    assert.deepEqual(wardrobe.listItems(), []);
    assert.equal(wardrobe.listItems(true)[0]?.status, 'archived');
    database.close();
  } finally {
    temp.close();
  }
});

test('upgrades version 3 databases with nullable task idempotency and keeps migration restart-idempotent', () => {
  const temp = createTempDatabase();
  try {
    seedVersion2Database(temp.file);
    const seeded = new BetterSqlite3(temp.file);
    seeded.prepare("ALTER TABLE wardrobe_items ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))").run();
    seeded.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(3, 'wardrobe_item_status', '2026-01-01T00:00:02.000Z');
    seeded.close();

    const database = createDatabase(temp.file);
    const columns = database.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string; notnull: number }>;
    assert.equal(columns.find((column) => column.name === 'idempotency_key')?.notnull, 0);
    assert.deepEqual(new MigrationsRepository(database).list(), [
      { version: 1, name: 'initial_business_schema' },
      { version: 2, name: 'harden_business_schema' },
      { version: 3, name: 'wardrobe_item_status' },
      { version: 4, name: 'render_task_idempotency' },
      { version: 5, name: 'render_persistence_invariants' },
      { version: 6, name: 'builtin_records' },
      { version: 7, name: 'wardrobe_categories_and_extended_metadata' },
      { version: 8, name: 'atelier_hub_tables' },
      { version: 9, name: 'search_fts_and_import_sessions' },
    ]);
    database.prepare('INSERT INTO tasks (id, kind, status, snapshot_json, idempotency_key) VALUES (?, ?, ?, ?, ?)').run(
      'task-v4', 'render', 'pending', '{}', 'same-request',
    );
    assert.throws(
      () => database.prepare('INSERT INTO tasks (id, kind, status, snapshot_json, idempotency_key) VALUES (?, ?, ?, ?, ?)').run(
        'task-v4-duplicate', 'render', 'pending', '{}', 'same-request',
      ),
      /unique/i,
    );
    database.close();

    const restarted = createDatabase(temp.file);
    assert.equal((restarted.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number }).count, 9);
    assert.equal((restarted.prepare('SELECT COUNT(*) AS count FROM tasks').get() as { count: number }).count, 1);
    restarted.close();
  } finally {
    temp.close();
  }
});

test('executes migration SQL before recording a migration', () => {
  const database = createDatabase(':memory:');
  const migrations = new MigrationsRepository(database);
  migrations.apply({ version: 99, name: 'test_sql_migration', sql: 'CREATE TABLE migration_sql_was_executed (id INTEGER)' });
  assert.equal(
    (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'migration_sql_was_executed'").get() as
      | { name: string }
      | undefined)?.name,
    'migration_sql_was_executed',
  );
  assert.equal(
    (database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 99').get() as { count: number }).count,
    1,
  );
  database.close();
});

test('rejects invalid asset hashes and unsafe storage keys at the database boundary', () => {
  const database = createDatabase(':memory:');
  const insert = database.prepare(
    `INSERT INTO asset_objects
      (id, kind, source, sha256, mime, extension, byte_size, storage_key, metadata_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  assert.throws(() => insert.run('bad-hash', 'reference', 'test', 'not-a-sha256', 'image/png', 'png', 1, 'assets/a.png', 'pending'), /constraint/i);
  for (const [id, storageKey] of [
    ['empty-key', ''],
    ['absolute-key', '/tmp/a.png'],
    ['traversal-key', '../a.png'],
    ['nested-traversal-key', 'assets/../a.png'],
    ['windows-absolute-key', 'C:\\tmp\\a.png'],
    ['windows-traversal-key', 'assets\\..\\a.png'],
  ]) {
    assert.throws(
      () => insert.run(id, 'reference', 'test', id.padEnd(64, 'a'), 'image/png', 'png', 1, storageKey, 'pending'),
      /constraint/i,
    );
  }
  database.close();
});

test('updates retryable migration entries and legacy references on upsert', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'legacy',
    sha256: '9'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 1,
    storageKey: 'assets/retry.png',
    metadataStatus: 'pending',
  });
  const migrations = new MigrationsRepository(database);
  const batch = migrations.createBatch({ sourceRoot: '/legacy', status: 'running' });
  const retryBatch = migrations.createBatch({ sourceRoot: '/legacy', status: 'running' });
  const firstEntry = migrations.upsertEntry(batch.id, {
    relativePath: 'coat.png',
    status: 'failed',
    errorMessage: 'decode failed',
    sourceMetadataJson: '{"attempt":1}',
  });
  const secondEntry = migrations.upsertEntry(batch.id, {
    relativePath: 'coat.png',
    status: 'imported',
    assetId: asset.id,
    errorMessage: null,
    sourceMetadataJson: '{"attempt":2}',
  });
  assert.equal(firstEntry.created, true);
  assert.equal(secondEntry.created, false);
  assert.equal(secondEntry.record.id, firstEntry.record.id);
  assert.deepEqual(
    {
      status: secondEntry.record.status,
      assetId: secondEntry.record.assetId,
      errorMessage: secondEntry.record.errorMessage,
      sourceMetadataJson: secondEntry.record.sourceMetadataJson,
    },
    { status: 'imported', assetId: asset.id, errorMessage: null, sourceMetadataJson: '{"attempt":2}' },
  );

  const firstRef = migrations.upsertLegacyAssetRef({
    sourceRoot: '/legacy',
    relativePath: 'coat.png',
    legacyId: 'coat-1',
    importBatchId: batch.id,
    sourceMetadataJson: '{"attempt":1}',
  });
  const secondRef = migrations.upsertLegacyAssetRef({
    sourceRoot: '/legacy',
    relativePath: 'coat.png',
    legacyId: 'coat-1',
    assetId: asset.id,
    importBatchId: retryBatch.id,
    sourceMetadataJson: '{"attempt":2}',
  });
  assert.equal(firstRef.created, true);
  assert.equal(secondRef.created, false);
  assert.deepEqual(
    {
      assetId: secondRef.record.assetId,
      importBatchId: secondRef.record.importBatchId,
      sourceMetadataJson: secondRef.record.sourceMetadataJson,
    },
    { assetId: asset.id, importBatchId: retryBatch.id, sourceMetadataJson: '{"attempt":2}' },
  );
  database.close();
});

test('finishes a migration batch with status, timestamp, and counts', () => {
  const database = createDatabase(':memory:');
  const migrations = new MigrationsRepository(database);
  const batch = migrations.createBatch({ sourceRoot: '/legacy', status: 'running' });
  const finished = migrations.finishBatch(batch.id, {
    status: 'completed',
    finishedAt: '2026-01-01T00:01:00.000Z',
    counts: { total: 2, imported: 1, failed: 1 },
  });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.finishedAt, '2026-01-01T00:01:00.000Z');
  assert.deepEqual(finished.counts, { total: 2, imported: 1, failed: 1 });
  database.close();
});

test('creates the complete schema on first open and preserves it after restart', () => {
  const temp = createTempDatabase();
  try {
    const first = createDatabase(temp.file);
    const tables = first
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);

    assert.deepEqual(tables, [
      'app_settings',
      'asset_metadata',
      'asset_objects',
      'asset_variants',
      'builtin_records',
      'calendar_records',
      'comfy_jobs',
      'credit_ledger',
      'import_sessions',
      'inspirations',
      'legacy_asset_refs',
      'migration_batches',
      'migration_entries',
      'outfit_search_fts',
      'outfit_search_fts_config',
      'outfit_search_fts_content',
      'outfit_search_fts_data',
      'outfit_search_fts_docsize',
      'outfit_search_fts_idx',
      'outfit_version_members',
      'outfit_versions',
      'outfits',
      'reference_favorites',
      'render_recipe_inputs',
      'render_recipes',
      'results',
      'schema_migrations',
      'tasks',
      'user_references',
      'wardrobe_categories',
      'wardrobe_item_versions',
      'wardrobe_items',
      'wardrobe_search_fts',
      'wardrobe_search_fts_config',
      'wardrobe_search_fts_content',
      'wardrobe_search_fts_data',
      'wardrobe_search_fts_docsize',
      'wardrobe_search_fts_idx',
    ]);
    first.close();

    const second = createDatabase(temp.file);
    assert.equal(
      (second.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number }).count,
      9,
    );
    second.close();
  } finally {
    temp.close();
  }
});

test('enforces render statuses and Comfy result task ownership at the database boundary', () => {
  const database = createDatabase(':memory:');
  try {
    const insertTask = database.prepare(
      'INSERT INTO tasks (id, kind, status, snapshot_json) VALUES (?, ?, ?, ?)',
    );
    insertTask.run('db-task-1', 'render', 'pending', '{}');
    insertTask.run('db-task-2', 'render', 'pending', '{}');
    assert.throws(() => insertTask.run('db-task-invalid-status', 'render', 'constructor', '{}'), /check|constraint/i);

    const insertJob = database.prepare(
      `INSERT INTO comfy_jobs (id, task_id, external_job_id, status, workflow_json, snapshot_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insertJob.run('db-job-1', 'db-task-1', 'db-external-1', 'queued', '{}', '{}');
    assert.throws(
      () => insertJob.run('db-job-invalid-status', 'db-task-1', 'db-external-invalid', 'toString', '{}', '{}'),
      /check|constraint/i,
    );

    const insertResult = database.prepare(
      `INSERT INTO results (id, task_id, comfy_job_id, status, snapshot_json)
       VALUES (?, ?, ?, ?, ?)`,
    );
    assert.throws(
      () => insertResult.run('db-result-mismatch', 'db-task-2', 'db-job-1', 'succeeded', '{}'),
      /task|mismatch|constraint|comfy/i,
    );
    assert.throws(
      () => insertResult.run('db-result-invalid-status', 'db-task-1', 'db-job-1', 'constructor', '{}'),
      /check|constraint/i,
    );
  } finally {
    database.close();
  }
});

test('configures foreign keys, WAL, busy timeout, and UTC timestamps', () => {
  const temp = createTempDatabase();
  try {
    const database = createDatabase(temp.file);
    assert.equal(database.pragma('foreign_keys', { simple: true }), 1);
    assert.equal(database.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(database.pragma('busy_timeout', { simple: true }), 5000);

    const createdAt = database
      .prepare("SELECT created_at FROM asset_objects WHERE sha256 = 'pragma-check'")
      .get();
    assert.equal(createdAt, undefined);
    database.close();
  } finally {
    temp.close();
  }
});

test('supports an in-memory database without requiring WAL mode', () => {
  const database = createDatabase(':memory:');
  assert.equal(database.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(database.pragma('busy_timeout', { simple: true }), 5000);
  assert.equal(
    (database.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number }).count,
    9,
  );
  database.close();
});

test('applies schema versions idempotently', () => {
  const temp = createTempDatabase();
  try {
    const database = createDatabase(temp.file);
    const migrations = new MigrationsRepository(database);
    assert.deepEqual(migrations.list(), [
      { version: 1, name: 'initial_business_schema' },
      { version: 2, name: 'harden_business_schema' },
      { version: 3, name: 'wardrobe_item_status' },
      { version: 4, name: 'render_task_idempotency' },
      { version: 5, name: 'render_persistence_invariants' },
      { version: 6, name: 'builtin_records' },
      { version: 7, name: 'wardrobe_categories_and_extended_metadata' },
      { version: 8, name: 'atelier_hub_tables' },
      { version: 9, name: 'search_fts_and_import_sessions' },
    ]);
    migrations.apply(1, 'initial_business_schema');
    assert.deepEqual(migrations.list(), [
      { version: 1, name: 'initial_business_schema' },
      { version: 2, name: 'harden_business_schema' },
      { version: 3, name: 'wardrobe_item_status' },
      { version: 4, name: 'render_task_idempotency' },
      { version: 5, name: 'render_persistence_invariants' },
      { version: 6, name: 'builtin_records' },
      { version: 7, name: 'wardrobe_categories_and_extended_metadata' },
      { version: 8, name: 'atelier_hub_tables' },
      { version: 9, name: 'search_fts_and_import_sessions' },
    ]);
    assert.throws(() => migrations.apply(1, 'different_name'), /different name/i);
    database.close();
  } finally {
    temp.close();
  }
});

test('enforces asset hashes, variant kinds, and parent foreign keys', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'fixture',
    sha256: 'a'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 12,
    width: 10,
    height: 20,
    storageKey: 'assets/a.png',
    metadataStatus: 'pending',
  });
  assert.equal(assets.findById(asset.id)?.sha256, 'a'.repeat(64));
  assert.throws(
    () =>
      assets.create({
        kind: 'generated',
        source: 'fixture',
        sha256: 'a'.repeat(64),
        mime: 'image/png',
        extension: 'png',
        byteSize: 1,
        storageKey: 'assets/duplicate.png',
        metadataStatus: 'pending',
      }),
    /unique/i,
  );

  database
    .prepare(
      `INSERT INTO asset_variants (id, asset_id, variant_kind, object_key, object_sha256, object_path)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run('variant-1', asset.id, 'original', 'obj-1', 'b'.repeat(64), 'assets/original.png');
  assert.throws(
    () =>
      database
        .prepare(
          `INSERT INTO asset_variants (id, asset_id, variant_kind, object_key, object_sha256, object_path)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run('variant-2', asset.id, 'original', 'obj-2', 'c'.repeat(64), 'assets/other.png'),
    /unique/i,
  );
  assert.throws(
    () =>
      database
        .prepare(
          `INSERT INTO asset_variants (id, asset_id, variant_kind, object_key, object_sha256, object_path)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run('variant-3', 'missing', 'preview', 'obj-3', 'd'.repeat(64), 'assets/missing.png'),
    /foreign key/i,
  );
  database.close();
});

test('enforces one metadata row per asset and version', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'wardrobe',
    source: 'fixture',
    sha256: 'e'.repeat(64),
    mime: 'image/jpeg',
    extension: 'jpg',
    byteSize: 100,
    storageKey: 'assets/e.jpg',
    metadataStatus: 'confirmed',
  });
  const insert = database.prepare(
    `INSERT INTO asset_metadata (id, asset_id, version, data_json, source, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insert.run('metadata-1', asset.id, 1, '{"label":"coat"}', 'manual', '2026-01-01T00:00:00.000Z');
  assert.throws(
    () => insert.run('metadata-duplicate', asset.id, 1, '{"label":"other"}', 'import', null),
    /unique/i,
  );
  insert.run('metadata-2', asset.id, 2, '{"label":"coat","color":"black"}', 'manual', null);
  assert.equal(
    (
      database
        .prepare('SELECT COUNT(*) AS count FROM asset_metadata WHERE asset_id = ?')
        .get(asset.id) as { count: number }
    ).count,
    2,
  );
  database.close();
});

test('makes legacy references and migration entries idempotent', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'legacy',
    sha256: 'f'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 42,
    storageKey: 'assets/f.png',
    metadataStatus: 'pending',
  });
  const batch = database
    .prepare(
      `INSERT INTO migration_batches (id, source_root, status, started_at)
       VALUES (?, ?, ?, ?) RETURNING id`,
    )
    .get('batch-1', '/legacy', 'running', '2026-01-01T00:00:00.000Z') as { id: string };
  const legacy = database.prepare(
    `INSERT INTO legacy_asset_refs
      (id, source_root, relative_path, legacy_id, asset_id, import_batch_id, source_metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  legacy.run('legacy-ref-1', '/legacy', 'a.png', 'legacy-a', asset.id, batch.id, '{"old":true}');
  assert.throws(
    () => legacy.run('legacy-ref-2', '/legacy', 'a.png', 'legacy-a', asset.id, batch.id, '{"old":true}'),
    /unique/i,
  );

  const entry = database.prepare(
    `INSERT INTO migration_entries (id, batch_id, relative_path, status)
     VALUES (?, ?, ?, ?)`,
  );
  entry.run('entry-1', batch.id, 'a.png', 'imported');
  assert.throws(() => entry.run('entry-2', batch.id, 'a.png', 'skipped'), /unique/i);
  database.close();
});

test('inserts and reads asset variants and metadata through the repository', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'fixture',
    sha256: '2'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 4,
    storageKey: 'assets/two.png',
    metadataStatus: 'pending',
  });

  const variant = assets.createVariant({
    assetId: asset.id,
    variantKind: 'original',
    objectKey: 'objects/two',
    objectSha256: '3'.repeat(64),
    objectPath: '/data/objects/two.png',
  });
  assert.equal(assets.findVariantById(variant.id)?.objectSha256, '3'.repeat(64));
  assert.deepEqual(assets.listVariants(asset.id), [variant]);

  const metadata = assets.createMetadata({
    assetId: asset.id,
    version: 1,
    dataJson: '{"label":"coat"}',
    source: 'import',
  });
  assert.deepEqual(assets.findMetadataById(metadata.id), metadata);
  assert.deepEqual(assets.listMetadata(asset.id), [metadata]);

  const legacy = assets.insertOrIgnoreLegacyAssetRef({
    sourceRoot: '/fixtures',
    relativePath: 'two.png',
    legacyId: 'legacy-two',
    assetId: asset.id,
    sourceMetadataJson: '{"old":true}',
  });
  assert.equal(legacy.created, true);
  assert.deepEqual(assets.findLegacyAssetRefById(legacy.record.id), legacy.record);
  const updatedLegacy = assets.upsertLegacyAssetRef({
    sourceRoot: '/fixtures',
    relativePath: 'two.png',
    legacyId: 'legacy-two',
    sourceMetadataJson: '{"old":false}',
  });
  assert.equal(updatedLegacy.created, false);
  assert.equal(updatedLegacy.record.sourceMetadataJson, '{"old":false}');
  assert.throws(
    () =>
      assets.createLegacyAssetRef({
        sourceRoot: '/fixtures',
        relativePath: 'two.png',
        legacyId: 'legacy-two',
        sourceMetadataJson: '{"old":false}',
      }),
    /already exists/i,
  );
  assert.equal(assets.findLegacyAssetRefById(legacy.record.id)?.sourceMetadataJson, '{"old":false}');
  database.close();
});

test('rejects invalid business JSON at the repository and schema boundaries', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'wardrobe',
    source: 'fixture',
    sha256: '4'.repeat(64),
    mime: 'image/jpeg',
    extension: 'jpg',
    byteSize: 4,
    storageKey: 'assets/four.jpg',
    metadataStatus: 'pending',
  });
  assert.throws(
    () => assets.createMetadata({ assetId: asset.id, version: 1, dataJson: '{broken', source: 'import' }),
    /invalid JSON/i,
  );
  const migrations = new MigrationsRepository(database);
  const batch = migrations.createBatch({ sourceRoot: '/json', status: 'running' });
  assert.throws(
    () => migrations.insertOrIgnoreEntry(batch.id, { relativePath: 'bad-entry', status: 'failed', sourceMetadataJson: '{broken' }),
    /invalid JSON/i,
  );
  assert.throws(
    () =>
      migrations.insertOrIgnoreLegacyAssetRef({
        sourceRoot: '/json',
        relativePath: 'bad-legacy',
        legacyId: 'bad',
        sourceMetadataJson: '{broken',
      }),
    /invalid JSON/i,
  );
  database
    .prepare(
      `INSERT INTO migration_batches (id, source_root, status, started_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run('json-batch', '/json', 'running', '2026-01-01T00:00:00.000Z');
  assert.throws(
    () =>
      database
        .prepare(
          `INSERT INTO migration_entries
             (id, batch_id, relative_path, status, source_metadata_json)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run('json-entry', 'json-batch', 'bad.json', 'failed', '{broken'),
    /check|constraint/i,
  );
  database.prepare(`INSERT INTO wardrobe_items (id, slug) VALUES (?, ?);`).run('json-wardrobe', 'json-wardrobe');
  assert.throws(
    () =>
      database
        .prepare(
          `INSERT INTO wardrobe_item_versions
             (id, wardrobe_item_id, version, snapshot_json)
           VALUES (?, ?, ?, ?)`,
        )
        .run('json-version', 'json-wardrobe', 1, '{broken'),
    /check|constraint/i,
  );
  database.close();
});

test('rejects empty variant locators and non-hex variant hashes', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'fixture',
    sha256: '5'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 4,
    storageKey: 'assets/five.png',
    metadataStatus: 'pending',
  });
  for (const field of ['objectKey', 'objectPath'] as const) {
    assert.throws(
      () =>
        assets.createVariant({
          assetId: asset.id,
          variantKind: 'bad-' + field,
          objectKey: field === 'objectKey' ? '' : 'objects/five',
          objectSha256: '6'.repeat(64),
          objectPath: field === 'objectPath' ? '' : '/data/five.png',
        }),
      /locator|empty|variant/i,
    );
  }
  assert.throws(
    () =>
      assets.createVariant({
        assetId: asset.id,
        variantKind: 'bad-hash',
        objectKey: 'objects/five',
        objectSha256: 'not-a-sha256',
        objectPath: '/data/five.png',
      }),
    /sha256|64|hex/i,
  );
  database.close();
});

test('returns existing records for repeated legacy references and migration entries', () => {
  const database = createDatabase(':memory:');
  const migrations = new MigrationsRepository(database);
  const batch = migrations.createBatch({ sourceRoot: '/rerun', status: 'running' });
  const firstLegacy = migrations.insertOrIgnoreLegacyAssetRef({
    sourceRoot: '/rerun',
    relativePath: 'coat.png',
    legacyId: 'legacy-coat',
    importBatchId: batch.id,
    sourceMetadataJson: '{"legacy":true}',
  });
  const secondLegacy = migrations.insertOrIgnoreLegacyAssetRef({
    sourceRoot: '/rerun',
    relativePath: 'coat.png',
    legacyId: 'legacy-coat',
    importBatchId: batch.id,
    sourceMetadataJson: '{"legacy":false}',
  });
  assert.equal(firstLegacy.created, true);
  assert.equal(secondLegacy.created, false);
  assert.equal(secondLegacy.record.id, firstLegacy.record.id);
  assert.equal(secondLegacy.record.sourceMetadataJson, '{"legacy":false}');

  const firstEntry = migrations.insertOrIgnoreEntry(batch.id, {
    relativePath: 'coat.png',
    status: 'imported',
  });
  const secondEntry = migrations.insertOrIgnoreEntry(batch.id, {
    relativePath: 'coat.png',
    status: 'failed',
  });
  assert.equal(firstEntry.created, true);
  assert.equal(secondEntry.created, false);
  assert.equal(secondEntry.record.id, firstEntry.record.id);
  assert.equal(secondEntry.record.status, 'failed');
  const secondBatch = migrations.createBatch({ sourceRoot: '/rerun', status: 'running' });
  assert.notEqual(secondBatch.id, batch.id);
  database.close();
});

test('strictly rejects impossible UTC calendar dates and times', () => {
  for (const value of [
    '2024-02-30T00:00:00.000Z',
    '2023-02-29T00:00:00.000Z',
    '2024-04-31T00:00:00.000Z',
    '2024-00-10T00:00:00.000Z',
    '2024-13-10T00:00:00.000Z',
    '2024-01-10T24:00:00.000Z',
    '2024-01-10T23:60:00.000Z',
    '2024-01-10T23:59:60.000Z',
  ]) {
    assert.throws(() => assertUtcIso(value, 'timestamp'), /UTC|timestamp|ISO/i);
  }
  for (const value of [
    '2024-02-29T23:59:59.999Z',
    '2023-02-28T00:00:00Z',
    '2024-12-31T23:59:59.123456789Z',
  ]) {
    assert.doesNotThrow(() => assertUtcIso(value, 'timestamp'));
  }
});

test('generates UTC timestamps and rejects non-UTC caller timestamps', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const migrations = new MigrationsRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'fixture',
    sha256: '7'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 4,
    storageKey: 'assets/seven.png',
    metadataStatus: 'pending',
  });
  assert.match(asset.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.throws(
    () =>
      assets.create({
        kind: 'reference',
        source: 'fixture',
        sha256: '8'.repeat(64),
        mime: 'image/png',
        extension: 'png',
        byteSize: 4,
        storageKey: 'assets/eight.png',
        metadataStatus: 'pending',
        createdAt: '2026-01-01T08:00:00+08:00',
      }),
    /UTC|timestamp|ISO/i,
  );
  assert.throws(
    () => migrations.createBatch({ sourceRoot: '/bad-time', status: 'running', startedAt: '2026-01-01T00:00:00' }),
    /UTC|timestamp|ISO/i,
  );
  const batch = migrations.createBatch({ sourceRoot: '/good-time', status: 'running' });
  assert.match(batch.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(batch.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  database.close();
});

test('rolls back a failed migration transaction atomically', () => {
  const database = createDatabase(':memory:');
  assert.throws(() => {
    database.transaction(() => {
      database
        .prepare(
          `INSERT INTO migration_batches (id, source_root, status, started_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run('batch-broken', '/broken', 'running', '2026-01-01T00:00:00.000Z');
      database.prepare('INSERT INTO migration_entries (id, batch_id, relative_path, status) VALUES (?, ?, ?, ?)').run(
        'entry-broken',
        'missing-batch',
        'broken.png',
        'failed',
      );
    })();
  }, /foreign key/i);
  assert.equal(
    (database.prepare('SELECT COUNT(*) AS count FROM migration_batches').get() as { count: number }).count,
    0,
  );
  database.close();
});

test('repositories insert and read assets and migration batches', () => {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const migrations = new MigrationsRepository(database);
  const asset = assets.create({
    kind: 'generated',
    source: 'comfyui',
    sha256: '1'.repeat(64),
    mime: 'image/webp',
    extension: 'webp',
    byteSize: 2048,
    width: 512,
    height: 768,
    storageKey: 'generated/one.webp',
    metadataStatus: 'pending',
  });
  assert.deepEqual(assets.findById(asset.id), asset);

  const batch = migrations.createBatch({
    sourceRoot: '/fixtures',
    status: 'running',
    startedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(migrations.findBatchById(batch.id), batch);
  const entry = migrations.addEntry(batch.id, {
    relativePath: 'one.webp',
    status: 'imported',
    assetId: asset.id,
  });
  assert.equal(migrations.listEntries(batch.id)[0]?.relativePath, entry.relativePath);
  database.close();
});

test('seeds builtin wardrobe categories including underwear and other and manages custom categories', async () => {
  const { ContentAddressedStore } = await import('../src/assets/contentAddressedStore.js');
  const { createBusinessServer } = await import('../src/http/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wardrobe-categories-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const initialRes = await fetch(`${baseUrl}/api/wardrobe/categories`);
    assert.equal(initialRes.status, 200);
    const initial = (await initialRes.json()) as { data: Array<{ id: string; name: string; legacyKey: string | null; isBuiltin: boolean; itemCount: number }> };
    assert.equal(initial.data.length, 12);
    assert(initial.data.some((c) => c.name === '内衣' && c.legacyKey === 'underwear' && c.isBuiltin));
    assert(initial.data.some((c) => c.name === '其他' && c.legacyKey === 'other' && c.isBuiltin));

    const createRes = await fetch(`${baseUrl}/api/wardrobe/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '围巾' }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { data: { id: string; name: string; legacyKey: string | null; isBuiltin: boolean } };
    assert.equal(created.data.name, '围巾');
    assert.equal(created.data.legacyKey, null);
    assert.equal(created.data.isBuiltin, false);

    const dupRes = await fetch(`${baseUrl}/api/wardrobe/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '围巾' }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(((await dupRes.json()) as { error: { code: string } }).error.code, 'CATEGORY_EXISTS');

    const delBuiltinRes = await fetch(`${baseUrl}/api/wardrobe/categories/cat-upper`, { method: 'DELETE' });
    assert.equal(delBuiltinRes.status, 422);
    assert.equal(((await delBuiltinRes.json()) as { error: { code: string } }).error.code, 'BUILTIN_CATEGORY');

    // Link an item to the custom category and verify 409 CATEGORY_IN_USE
    const asset = new AssetsRepository(database).create({
      kind: 'wardrobe',
      source: 'test',
      sha256: 'a'.repeat(64),
      mime: 'image/png',
      extension: 'png',
      byteSize: 10,
      storageKey: 'objects/sha256/aa/aa/test.png',
      metadataStatus: 'confirmed',
    });
    new WardrobeRepository(database).createItemWithVersion('scarf-1', asset.id, {
      name: '羊绒围巾',
      category: '围巾',
      status: 'confirmed',
      tags: [],
      assetId: asset.id,
    });
    const delInUseRes = await fetch(`${baseUrl}/api/wardrobe/categories/${created.data.id}`, { method: 'DELETE' });
    assert.equal(delInUseRes.status, 409);
    assert.equal(((await delInUseRes.json()) as { error: { code: string } }).error.code, 'CATEGORY_IN_USE');

    // Create another unused custom category and delete it
    const unusedRes = await fetch(`${baseUrl}/api/wardrobe/categories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '腰带' }),
    });
    const unused = (await unusedRes.json()) as { data: { id: string } };
    const delOkRes = await fetch(`${baseUrl}/api/wardrobe/categories/${unused.data.id}`, { method: 'DELETE' });
    assert.equal(delOkRes.status, 204);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
