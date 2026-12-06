import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createBusinessServer } from '../src/http/server.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

type OutfitFixture = {
  baseUrl: string;
  database: ReturnType<typeof createDatabase>;
  assetId: string;
  canonicalAssetId: string;
};

async function withOutfitFixture(run: (fixture: OutfitFixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'outfit-enhanced-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'garment.png');
  const asset = assets.create({
    kind: 'wardrobe',
    source: 'upload',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: stored.width,
    height: stored.height,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });
  const canonicalAsset = assets.create({
    kind: 'wardrobe',
    source: 'outfit_composite',
    sha256: 'b'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: stored.byteSize,
    width: 1024,
    height: 1280,
    storageKey: stored.storageKey + '.composite',
    metadataStatus: 'confirmed',
  });
  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run({ baseUrl, database, assetId: asset.id, canonicalAssetId: canonicalAsset.id });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function jsonReq(baseUrl: string, route: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

test('creates outfits with Unicode slots, enriches members, and supports metadata and canonicalAssetId', async () => {
  await withOutfitFixture(async ({ baseUrl, assetId, canonicalAssetId }) => {
    const upper = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '米白羊绒针织衫', category: '上衣', assetId }),
    });
    const lower = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '炭灰西装阔腿裤', category: '下装', assetId }),
    });

    const created = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '早秋松弛通勤',
        scene: '日常通勤',
        season: '春秋',
        tempRange: '16°C – 22°C',
        styleTags: ['静奢', '通勤'],
        notes: '适合微凉阴雨天',
        favorite: true,
        canonicalAssetId,
        members: [
          { slot: '上衣', wardrobeItemVersionId: upper.body.data.currentVersion.id },
          { slot: '下装', wardrobeItemVersionId: lower.body.data.currentVersion.id },
        ],
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.scene, '日常通勤');
    assert.equal(created.body.data.season, '春秋');
    assert.equal(created.body.data.tempRange, '16°C – 22°C');
    assert.deepEqual(created.body.data.styleTags, ['静奢', '通勤']);
    assert.equal(created.body.data.notes, '适合微凉阴雨天');
    assert.equal(created.body.data.favorite, true);
    assert.equal(created.body.data.canonicalAssetId, canonicalAssetId);
    assert.equal(created.body.data.currentVersion.canonicalAssetId, canonicalAssetId);
    assert.match(created.body.data.canonicalImageUrl, /\/api\/assets\/.+\/content$/);

    const members = created.body.data.currentVersion.members;
    assert.equal(members.length, 2);
    const upperMember = members.find((m: any) => m.slot === '上衣');
    assert.equal(upperMember.wardrobeItemId, upper.body.data.id);
    assert.match(upperMember.assetContentUrl, /\/api\/assets\/.+\/content$/);

    // Slash in slot is rejected
    const badSlot = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Slot',
        members: [{ slot: '上衣/外套', wardrobeItemVersionId: upper.body.data.currentVersion.id }],
      }),
    });
    assert.equal(badSlot.status, 422);
  });
});

test('enforces dress vs upper/lower exclusivity with 422 OUTFIT_SLOT_CONFLICT', async () => {
  await withOutfitFixture(async ({ baseUrl, assetId }) => {
    const dress = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '法式真丝连衣裙', category: '连衣裙', assetId }),
    });
    const upper = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '白衬衫', category: 'upper', assetId }),
    });
    const coat = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '风衣外套', category: '外套', assetId }),
    });

    const conflictRes = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '互斥套装',
        members: [
          { slot: '连衣裙', wardrobeItemVersionId: dress.body.data.currentVersion.id },
          { slot: '上衣', wardrobeItemVersionId: upper.body.data.currentVersion.id },
        ],
      }),
    });
    assert.equal(conflictRes.status, 422);
    assert.equal(conflictRes.body.error.code, 'OUTFIT_SLOT_CONFLICT');

    // Dress + outerwear is allowed!
    const validDressCoat = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '风衣配裙',
        members: [
          { slot: '连衣裙', wardrobeItemVersionId: dress.body.data.currentVersion.id },
          { slot: '外套', wardrobeItemVersionId: coat.body.data.currentVersion.id },
        ],
      }),
    });
    assert.equal(validDressCoat.status, 201);

    // Updating version to add upper alongside dress also triggers OUTFIT_SLOT_CONFLICT
    const versionConflict = await jsonReq(baseUrl, `/api/outfits/${validDressCoat.body.data.id}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        members: [
          { slot: '连衣裙', wardrobeItemVersionId: dress.body.data.currentVersion.id },
          { slot: '上衣', wardrobeItemVersionId: upper.body.data.currentVersion.id },
        ],
      }),
    });
    assert.equal(versionConflict.status, 422);
    assert.equal(versionConflict.body.error.code, 'OUTFIT_SLOT_CONFLICT');
  });
});

test('supports filtering, search, PATCH, version canonicalAssetId, and soft DELETE', async () => {
  await withOutfitFixture(async ({ baseUrl, database, assetId, canonicalAssetId }) => {
    const item = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '月光缎面衬衫', category: '上衣', assetId }),
    });
    const vid = item.body.data.currentVersion.id;

    const o1 = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '美术馆约会',
        scene: '约会出游',
        styleTags: ['法式'],
        members: [{ slot: '上衣', wardrobeItemVersionId: vid }],
      }),
    });
    const o2 = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '利落会议',
        scene: '日常通勤',
        members: [{ slot: '上衣', wardrobeItemVersionId: vid }],
      }),
    });

    // Simulate o1 has try-on result
    database.prepare('UPDATE outfits SET try_on_asset_id = ? WHERE id = ?').run(canonicalAssetId, o1.body.data.id);

    const sceneFiltered = await jsonReq(baseUrl, `/api/outfits?scene=${encodeURIComponent('通勤')}`);
    assert.equal(sceneFiltered.body.data.length, 1);
    assert.equal(sceneFiltered.body.data[0].id, o2.body.data.id);

    const triedOnly = await jsonReq(baseUrl, '/api/outfits?tryOnStatus=tried');
    assert.equal(triedOnly.body.data.length, 1);
    assert.equal(triedOnly.body.data[0].id, o1.body.data.id);

    const untriedOnly = await jsonReq(baseUrl, '/api/outfits?tryOnStatus=untried');
    assert.equal(untriedOnly.body.data.length, 1);
    assert.equal(untriedOnly.body.data[0].id, o2.body.data.id);

    // Search by member name Chinese substring & unsafe FTS5 chars
    const searchMember = await jsonReq(baseUrl, `/api/outfits?q=${encodeURIComponent('缎面')}`);
    assert.equal(searchMember.body.data.length, 2);

    const unsafeSearch = await jsonReq(baseUrl, `/api/outfits?q=${encodeURIComponent('18°C "C++"')}`);
    assert.equal(unsafeSearch.status, 200);

    // PATCH updates metadata + canonicalAssetId
    const patched = await jsonReq(baseUrl, `/api/outfits/${o2.body.data.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '精简通勤', notes: '更新备注', canonicalAssetId }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.name, '精简通勤');
    assert.equal(patched.body.data.notes, '更新备注');
    assert.equal(patched.body.data.canonicalAssetId, canonicalAssetId);

    // Create version with canonicalAssetId
    const v2 = await jsonReq(baseUrl, `/api/outfits/${o1.body.data.id}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ members: [{ slot: '上衣', wardrobeItemVersionId: vid }], canonicalAssetId }),
    });
    assert.equal(v2.status, 201);
    assert.equal(v2.body.data.currentVersion.version, 2);
    assert.equal(v2.body.data.currentVersion.canonicalAssetId, canonicalAssetId);

    // Soft delete
    const del = await fetch(`${baseUrl}/api/outfits/${o2.body.data.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    const getDeleted = await jsonReq(baseUrl, `/api/outfits/${o2.body.data.id}`);
    assert.equal(getDeleted.status, 404);
    const delAgain = await fetch(`${baseUrl}/api/outfits/${o2.body.data.id}`, { method: 'DELETE' });
    assert.equal(delAgain.status, 404);
    const listAfterDel = await jsonReq(baseUrl, '/api/outfits');
    assert.equal(listAfterDel.body.data.length, 1);
  });
});
