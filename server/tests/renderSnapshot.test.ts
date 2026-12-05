import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { RenderTasksRepository } from '../src/db/repositories/renderTasksRepository.js';
import { WardrobeRepository } from '../src/wardrobe/wardrobeRepository.js';
import { RenderSnapshotError, RenderSnapshotResolver } from '../src/render/renderSnapshot.js';

function fixture() {
  const database = createDatabase(':memory:');
  const assets = new AssetsRepository(database);
  const render = new RenderTasksRepository(database);
  const wardrobe = new WardrobeRepository(database);
  const asset = assets.create({
    kind: 'reference',
    source: 'test',
    sha256: 'a'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 1,
    storageKey: 'assets/reference.png',
    metadataStatus: 'confirmed',
  });
  assets.createMetadata({
    assetId: asset.id,
    version: 1,
    dataJson: JSON.stringify({ width: 1024, height: 1024, label: 'reference' }),
    source: 'test',
    confirmation: 'manual',
    confirmedAt: '2026-01-01T00:00:00.000Z',
  });
  const recipe = render.createRecipe({
    id: 'recipe-1',
    name: 'test-recipe',
    version: 1,
    recipe: { graph: 'server-owned' },
    snapshot: { graph: 'server-owned' },
  });
  return { database, assets, render, wardrobe, asset, recipe, resolver: new RenderSnapshotResolver(database) };
}

function createWardrobeFixture(f: ReturnType<typeof fixture>) {
  const created = f.wardrobe.createItemWithVersion('blue-coat', f.asset.id, {
    name: 'Blue coat',
    category: 'outerwear',
    status: 'confirmed',
    tags: ['blue'],
    attributes: { warmth: 3 },
    assetId: f.asset.id,
  });
  return created;
}

test('resolves and freezes an asset snapshot with persisted metadata', () => {
  const f = fixture();
  try {
    const snapshot = f.resolver.resolve({
      recipeId: f.recipe.id,
      recipeVersion: 1,
      assetId: f.asset.id,
      prompt: 'business prompt',
      seed: 42,
    });
    assert.equal(snapshot.recipe.id, f.recipe.id);
    assert.equal(snapshot.asset?.record.id, f.asset.id);
    assert.deepEqual(snapshot.asset?.metadata[0]?.data, { width: 1024, height: 1024, label: 'reference' });
    assert.equal(snapshot.parameters.prompt, 'business prompt');
    assert.equal(snapshot.parameters.seed, 42);
    assert(Object.isFrozen(snapshot));
    assert(Object.isFrozen(snapshot.asset));
    assert(Object.isFrozen(snapshot.asset?.metadata));
    assert.throws(() => {
      (snapshot.parameters as { prompt?: string }).prompt = 'tampered';
    }, TypeError);
    assert.equal(snapshot.parameters.prompt, 'business prompt');
  } finally {
    f.database.close();
  }
});

test('rejects a missing asset reference', () => {
  const f = fixture();
  try {
    assert.throws(
      () => f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, assetId: 'missing-asset' }),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'ASSET_NOT_FOUND',
    );
  } finally {
    f.database.close();
  }
});

test('rejects an archived wardrobe item version', () => {
  const f = fixture();
  try {
    const created = createWardrobeFixture(f);
    f.wardrobe.archiveItem(created.item.id);
    assert.throws(
      () => f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, wardrobeItemVersionId: created.version.id }),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'WARDROBE_ARCHIVED',
    );
  } finally {
    f.database.close();
  }
});

test('resolves an outfit version and freezes its member versions', () => {
  const f = fixture();
  try {
    const created = createWardrobeFixture(f);
    f.database.prepare('INSERT INTO outfits (id, name) VALUES (?, ?)').run('outfit-1', 'Blue look');
    f.database.prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json) VALUES (?, ?, ?, ?)').run(
      'outfit-version-1',
      'outfit-1',
      1,
      JSON.stringify({ name: 'Blue look', itemCount: 1 }),
    );
    f.database.prepare(`
      INSERT INTO outfit_version_members
        (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json)
      VALUES (?, ?, ?, ?, ?)
    `).run('outfit-member-1', 'outfit-version-1', created.version.id, 'outerwear', JSON.stringify({ slot: 'outerwear', item: 'Blue coat' }));

    const snapshot = f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, outfitVersionId: 'outfit-version-1' });
    assert.equal(snapshot.outfit?.record.id, 'outfit-version-1');
    assert.equal(snapshot.outfit?.members[0]?.wardrobe.version.id, created.version.id);
    assert.equal(snapshot.outfit?.members[0]?.wardrobe.asset.record.id, f.asset.id);
    assert(Object.isFrozen(snapshot.outfit));
    assert(Object.isFrozen(snapshot.outfit?.members));
    assert(Object.isFrozen(snapshot.outfit?.members[0]));
  } finally {
    f.database.close();
  }
});

test('rejects a multi-member outfit without a canonical reference instead of selecting its first member', () => {
  const f = fixture();
  try {
    const first = createWardrobeFixture(f);
    const second = f.wardrobe.createItemWithVersion('blue-skirt', f.asset.id, {
      name: 'Blue skirt',
      category: 'lower',
      status: 'confirmed',
      tags: ['blue'],
      attributes: { warmth: 1 },
      assetId: f.asset.id,
    });
    f.database.prepare('INSERT INTO outfits (id, name) VALUES (?, ?)').run('outfit-multi', 'Blue look');
    f.database.prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json) VALUES (?, ?, ?, ?)').run(
      'outfit-version-multi',
      'outfit-multi',
      1,
      JSON.stringify({ name: 'Blue look', members: [{ slot: 'outerwear', wardrobeItemVersionId: first.version.id }, { slot: 'lower', wardrobeItemVersionId: second.version.id }] }),
    );
    for (const [id, versionId, slot] of [['outfit-member-outerwear', first.version.id, 'outerwear'], ['outfit-member-lower', second.version.id, 'lower']] as const) {
      f.database.prepare(`
        INSERT INTO outfit_version_members
          (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, 'outfit-version-multi', versionId, slot, JSON.stringify({ slot, wardrobeItemVersionId: versionId }));
    }

    const resolved = f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.asset.id, outfitVersionId: 'outfit-version-multi', poseAssetId: f.asset.id });
    assert.equal(resolved.outfit?.members.length, 2);
    assert.equal(JSON.stringify(resolved.outfit?.record.snapshot), JSON.stringify({ name: 'Blue look', members: [{ slot: 'outerwear', wardrobeItemVersionId: first.version.id }, { slot: 'lower', wardrobeItemVersionId: second.version.id }] }));
    assert.throws(
      () => f.resolver.resolveBusiness({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.asset.id, outfitVersionId: 'outfit-version-multi', poseAssetId: f.asset.id }),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'PREPROCESS_NOT_READY',
    );
  } finally {
    f.database.close();
  }
});

test('rejects missing persisted source references', () => {
  const f = fixture();
  try {
    assert.throws(
      () => f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, prompt: 'no source' }),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'SOURCE_REFERENCE_REQUIRED',
    );
  } finally {
    f.database.close();
  }
});

test('rejects recipe version and untrusted workflow input tampering', () => {
  const f = fixture();
  try {
    assert.throws(
      () => f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 99, assetId: f.asset.id }),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'RECIPE_VERSION_MISMATCH',
    );
    assert.throws(
      () => f.resolver.resolve({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.asset.id, workflow: { '1': { class_type: 'evil' } } } as never),
      (error: unknown) => error instanceof RenderSnapshotError && error.code === 'UNSUPPORTED_INPUT',
    );
  } finally {
    f.database.close();
  }
});
