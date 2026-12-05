import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { MigrationsRepository } from '../src/db/repositories/migrationsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { LegacyImporter } from '../src/import/legacyImporter.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAQAAAC1HAwCAAAAEElEQVR42mNk+M/wH4QYGBgAAAQAAQEGAP3E3mQAAAAASUVORK5CYII=',
  'base64',
);

type Fixture = { root: string; database: ReturnType<typeof createDatabase>; assetsRoot: string; close: () => void };

function fixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-comfyui-'));
  const database = createDatabase(':memory:');
  const assetsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-assets-'));
  return { root, database, assetsRoot, close: () => { database.close(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(assetsRoot, { recursive: true, force: true }); } };
}

function writeImage(root: string, relativePath: string, bytes = PNG): void {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function makeImporter(f: Fixture) {
  return new LegacyImporter({
    sourceRoot: f.root,
    database: f.database,
    store: new ContentAddressedStore(f.assetsRoot),
  });
}

test('imports legacy images, metadata, variants, references, entries, and batch', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/person.png');
  writeImage(f.root, 'thumbs/person.png');
  fs.mkdirSync(path.join(f.root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'data/catalogue.json'), JSON.stringify({ id: 'person-1', image: 'img/person.png', title: 'Person', nested: { prompt: 'portrait' } }));

  const summary = await makeImporter(f).run();
  assert.equal(summary.imported, 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.errors.length, 0);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_objects').get() as { count: number }).count, 1);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_variants').get() as { count: number }).count, 2);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_metadata').get() as { count: number }).count, 1);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM legacy_asset_refs').get() as { count: number }).count, 2);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM migration_entries').get() as { count: number }).count, 2);
  assert.equal((f.database.prepare('SELECT status FROM migration_batches').get() as { status: string }).status, 'completed');
  const metadata = f.database.prepare('SELECT data_json, source, confirmation FROM asset_metadata').get() as { data_json: string; source: string; confirmation: string };
  assert.deepEqual(JSON.parse(metadata.data_json), { id: 'person-1', image: 'img/person.png', title: 'Person', nested: { prompt: 'portrait' } });
  assert.equal(metadata.source, 'legacy-comfyui');
  assert.equal(metadata.confirmation, 'unreviewed');
  assert.match(summary.batchId ?? '', /^[0-9a-f-]+$/);
  assert.ok(fs.existsSync(path.join(f.assetsRoot, 'objects/sha256')));
});

test('rerunning the same source creates a new batch without duplicate assets', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/person.png');
  const importer = makeImporter(f);
  const first = await importer.run();
  const second = await importer.run();
  assert.equal(first.imported, 1);
  assert.equal(second.imported, 1);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_objects').get() as { count: number }).count, 1);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM legacy_asset_refs').get() as { count: number }).count, 1);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM migration_entries').get() as { count: number }).count, 2);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM migration_batches').get() as { count: number }).count, 2);
  assert.equal(second.conflicts, 0);
});

test('dry run scans and hashes without changing database or object storage', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/person.png');
  const summary = await makeImporter(f).run({ dryRun: true });
  assert.equal(summary.scanned, 1);
  assert.equal(summary.imported, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.batchId, undefined);
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_objects').get() as { count: number }).count, 0);
  assert.equal(fs.existsSync(path.join(f.assetsRoot, 'objects')), false);
});

test('imports an image without a manifest with pending metadata', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/orphan.png');
  const summary = await makeImporter(f).run();
  assert.equal(summary.imported, 1);
  const row = f.database.prepare('SELECT metadata_status FROM asset_objects').get() as { metadata_status: string };
  assert.equal(row.metadata_status, 'pending');
  assert.equal((f.database.prepare('SELECT COUNT(*) AS count FROM asset_metadata').get() as { count: number }).count, 0);
});

test('records malformed manifests and missing referenced files while importing healthy files', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/healthy.png');
  fs.mkdirSync(path.join(f.root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'data/broken.json'), '{broken');
  fs.writeFileSync(path.join(f.root, 'data/missing.json'), JSON.stringify({ id: 'missing-id', image: 'img/missing.png' }));
  const summary = await makeImporter(f).run();
  assert.equal(summary.imported, 1);
  assert.ok(summary.missing >= 1);
  assert.ok(summary.failed >= 1);
  assert.ok(summary.errors.some((error) => error.includes('broken')));
  assert.ok(summary.errors.some((error) => error.includes('missing')));
  assert.ok(summary.batchId);
  const entries = new MigrationsRepository(f.database).listEntries(summary.batchId);
  assert.ok(entries.some((entry) => entry.status === 'failed' && entry.relativePath.includes('missing')));
});

test('rejects unsafe paths and non-image files and leaves legacy files untouched', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/person.png');
  fs.writeFileSync(path.join(f.root, 'img/readme.txt'), 'ignore');
  fs.mkdirSync(path.join(f.root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'manifest.json'), JSON.stringify({ image: '../outside.png' }));
  const original = fs.readFileSync(path.join(f.root, 'img/person.png'));
  const summary = await makeImporter(f).run();
  assert.equal(summary.imported, 1);
  assert.ok(summary.errors.some((error) => /unsafe|path|outside/i.test(error)));
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'img/person.png')), original);
  assert.equal(fs.existsSync(path.join(f.root, 'img/readme.txt')), true);
});

test('skips dependency and runtime directories during the default scan', async (t) => {
  const f = fixture();
  t.after(f.close);
  writeImage(f.root, 'img/included.png');
  writeImage(f.root, 'node_modules/dependency.png');
  writeImage(f.root, '.git/object.png');
  writeImage(f.root, '.data/generated.png');
  fs.mkdirSync(path.join(f.root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'data/catalogue.json'), JSON.stringify({ image: 'node_modules/dependency.png' }));
  const summary = await makeImporter(f).run({ dryRun: true });
  assert.equal(summary.scanned, 1);
  assert.equal(summary.imported, 1);
  assert.equal(summary.errors.some((error) => /dependency|object|generated/.test(error)), false);
});
