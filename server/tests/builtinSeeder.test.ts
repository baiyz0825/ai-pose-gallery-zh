import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createDatabase } from '../src/db/database.js';
import { seedBuiltins } from '../src/import/builtinSeeder.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAQAAAC1HAwCAAAAEElEQVR42mNk+M/wH4QYGBgAAAQAAQEGAP3E3mQAAAAASUVORK5CYII=', 'base64');

test('seeds costume, outfit members, and pose metadata idempotently', async (t) => {
  const sourceRoot = mkdtempSync(path.join(os.tmpdir(), 'builtin-source-'));
  const assetsRoot = mkdtempSync(path.join(os.tmpdir(), 'builtin-assets-'));
  const database = createDatabase(':memory:');
  t.after(() => { database.close(); rmSync(sourceRoot, { recursive: true, force: true }); rmSync(assetsRoot, { recursive: true, force: true }); });

  mkdirSync(path.join(sourceRoot, 'img/costume'), { recursive: true });
  mkdirSync(path.join(sourceRoot, 'data/charadb'), { recursive: true });
  writeFileSync(path.join(sourceRoot, 'img/costume/C001.png'), PNG);
  writeFileSync(path.join(sourceRoot, 'data/costume-zh.json'), JSON.stringify([
    { id: 'C001', 服装名称: 'Blue shirt', 标签: ['blue', 'shirt'], 预览图: 'img/costume/C001.png' },
  ]));
  writeFileSync(path.join(sourceRoot, 'data/charadb/outfits-public.json'), JSON.stringify([
    { id: 'O001', jp: 'Blue outfit', tags: 'blue shirt' },
  ]));
  writeFileSync(path.join(sourceRoot, 'data/pose-zh.json'), JSON.stringify([
    { id: 'P001', 姿势名称: 'standing', 原图: 'img/costume/C001.png' },
  ]));

  const first = await seedBuiltins({ sourceRoot, database, store: new ContentAddressedStore(assetsRoot) });
  assert.equal(first.failed, 0);
  assert.equal(first.wardrobeItems, 1);
  assert.equal(first.outfits, 1);
  assert.equal(first.outfitMembers, 1);
  assert.equal((database.prepare("SELECT kind FROM asset_objects WHERE sha256 = (SELECT sha256 FROM asset_objects LIMIT 1)").get() as { kind: string }).kind, 'wardrobe');
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM builtin_records WHERE kind = ?').get('pose') as { count: number }).count, 1);

  const second = await seedBuiltins({ sourceRoot, database, store: new ContentAddressedStore(assetsRoot) });
  assert.equal(second.failed, 0);
  assert.equal(second.wardrobeItems, 0);
  assert.equal(second.outfits, 0);
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM wardrobe_items').get() as { count: number }).count, 1);
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM outfits').get() as { count: number }).count, 1);
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM outfit_version_members').get() as { count: number }).count, 1);
});

test('dry run does not write database or object storage', async (t) => {
  const sourceRoot = mkdtempSync(path.join(os.tmpdir(), 'builtin-dry-source-'));
  const assetsRoot = mkdtempSync(path.join(os.tmpdir(), 'builtin-dry-assets-'));
  const database = createDatabase(':memory:');
  t.after(() => { database.close(); rmSync(sourceRoot, { recursive: true, force: true }); rmSync(assetsRoot, { recursive: true, force: true }); });
  mkdirSync(path.join(sourceRoot, 'img/costume'), { recursive: true });
  mkdirSync(path.join(sourceRoot, 'data'), { recursive: true });
  writeFileSync(path.join(sourceRoot, 'img/costume/C001.png'), PNG);
  writeFileSync(path.join(sourceRoot, 'data/costume-zh.json'), JSON.stringify([{ id: 'C001', 预览图: 'img/costume/C001.png' }]));
  const result = await seedBuiltins({ sourceRoot, database, store: new ContentAddressedStore(assetsRoot), dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal((database.prepare('SELECT COUNT(*) AS count FROM asset_objects').get() as { count: number }).count, 0);
  assert.equal(fs.existsSync(path.join(assetsRoot, 'objects')), false);
});
