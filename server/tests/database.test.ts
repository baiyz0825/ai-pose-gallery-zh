import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { MigrationsRepository } from '../src/db/repositories/migrationsRepository.js';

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

test('creates the complete schema on first open and preserves it after restart', () => {
  const temp = createTempDatabase();
  try {
    const first = createDatabase(temp.file);
    const tables = first
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);

    assert.deepEqual(tables, [
      'asset_metadata',
      'asset_objects',
      'asset_variants',
      'comfy_jobs',
      'legacy_asset_refs',
      'migration_batches',
      'migration_entries',
      'outfit_version_members',
      'outfit_versions',
      'outfits',
      'render_recipe_inputs',
      'render_recipes',
      'results',
      'schema_migrations',
      'tasks',
      'wardrobe_item_versions',
      'wardrobe_items',
    ]);
    first.close();

    const second = createDatabase(temp.file);
    assert.equal(
      (second.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number }).count,
      1,
    );
    second.close();
  } finally {
    temp.close();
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
    1,
  );
  database.close();
});

test('applies schema versions idempotently', () => {
  const temp = createTempDatabase();
  try {
    const database = createDatabase(temp.file);
    const migrations = new MigrationsRepository(database);
    assert.deepEqual(migrations.list(), [{ version: 1, name: 'initial_business_schema' }]);
    migrations.apply(1, 'initial_business_schema');
    assert.deepEqual(migrations.list(), [{ version: 1, name: 'initial_business_schema' }]);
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
