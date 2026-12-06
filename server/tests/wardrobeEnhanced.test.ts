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

type WardrobeFixture = {
  baseUrl: string;
  database: ReturnType<typeof createDatabase>;
  assetId: string;
  cutoutAssetId: string;
};

async function withWardrobeFixture(run: (fixture: WardrobeFixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-enhanced-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'shirt.png');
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
  const cutoutAsset = assets.create({
    kind: 'wardrobe',
    source: 'import',
    sha256: 'c'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: stored.byteSize,
    width: 1,
    height: 1,
    storageKey: stored.storageKey + '.cutout',
    metadataStatus: 'confirmed',
  });
  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run({ baseUrl, database, assetId: asset.id, cutoutAssetId: cutoutAsset.id });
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

test('auto-generates unique slugs, preserves category values, and supports extended metadata', async () => {
  await withWardrobeFixture(async ({ baseUrl, assetId, cutoutAssetId }) => {
    const res1 = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '月光缎面衬衫',
        category: '上衣',
        assetId,
        cutoutAssetId,
        season: '春秋',
        colorHex: '#F3EEE5',
        colorName: '象牙白',
        size: 'S',
        material: '桑蚕丝',
        tags: ['通勤', '缎面'],
      }),
    });
    assert.equal(res1.status, 201);
    assert.match(res1.body.data.slug, /^item-[a-z0-9]+$/);
    assert.equal(res1.body.data.currentVersion.category, '上衣');
    assert.equal(res1.body.data.currentVersion.cutoutAssetId, cutoutAssetId);
    assert.match(res1.body.data.currentVersion.cutoutContentUrl, /\/api\/assets\/.+\/content$/);
    assert.equal(res1.body.data.lastWornAt, null);
    assert.equal(res1.body.data.lastWornDays, null);
    assert.equal(res1.body.data.wearStatus, '可穿');
    assert.equal(res1.body.data.season, '春秋');
    assert.equal(res1.body.data.colorName, '象牙白');
    assert.equal(res1.body.data.material, '桑蚕丝');

    // Legacy English category key preserves original value while matching Chinese filter
    const res2 = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Classic Tee',
        category: 'upper',
        assetId,
        season: '夏季',
      }),
    });
    assert.equal(res2.status, 201);
    assert.equal(res2.body.data.slug, 'classic-tee');
    assert.equal(res2.body.data.currentVersion.category, 'upper');

    // Duplicate ASCII name generates another unique slug
    const res3 = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Classic Tee',
        category: '上衣',
        assetId,
      }),
    });
    assert.equal(res3.status, 201);
    assert.notEqual(res3.body.data.slug, res2.body.data.slug);

    // Bidirectional category filtering
    const filterZh = await jsonReq(baseUrl, `/api/wardrobe/items?category=${encodeURIComponent('上衣')}`);
    assert.equal(filterZh.status, 200);
    assert.equal(filterZh.body.data.length, 3);

    const filterEn = await jsonReq(baseUrl, '/api/wardrobe/items?category=upper');
    assert.equal(filterEn.status, 200);
    assert.equal(filterEn.body.data.length, 3);

    // Season filter
    const filterSeason = await jsonReq(baseUrl, `/api/wardrobe/items?season=${encodeURIComponent('夏季')}`);
    assert.equal(filterSeason.status, 200);
    assert.equal(filterSeason.body.data.length, 1);
    assert.equal(filterSeason.body.data[0].id, res2.body.data.id);

    // Category itemCount reflects active items across both legacy and Chinese names
    const cats = await jsonReq(baseUrl, '/api/wardrobe/categories');
    const upperCat = cats.body.data.find((c: any) => c.name === '上衣');
    assert.equal(upperCat.itemCount, 3);
  });
});

test('PATCH updates metadata in place without incrementing version, and increments version for snapshot fields', async () => {
  await withWardrobeFixture(async ({ baseUrl, assetId }) => {
    const created = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '羊毛大衣', category: '外套', assetId }),
    });
    const id = created.body.data.id;
    assert.equal(created.body.data.currentVersion.version, 1);

    const metaPatch = await jsonReq(baseUrl, `/api/wardrobe/items/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ favorite: true, wearStatus: '在洗', material: '美利奴羊毛' }),
    });
    assert.equal(metaPatch.status, 200);
    assert.equal(metaPatch.body.data.currentVersion.version, 1);
    assert.equal(metaPatch.body.data.favorite, true);
    assert.equal(metaPatch.body.data.wearStatus, '在洗');
    assert.equal(metaPatch.body.data.material, '美利奴羊毛');

    const versionPatch = await jsonReq(baseUrl, `/api/wardrobe/items/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '双面羊绒大衣', wearStatus: '可穿' }),
    });
    assert.equal(versionPatch.status, 200);
    assert.equal(versionPatch.body.data.currentVersion.version, 2);
    assert.equal(versionPatch.body.data.currentVersion.name, '双面羊绒大衣');
    assert.equal(versionPatch.body.data.wearStatus, '可穿');
  });
});

test('supports archive/restore, wear+1, idle filtering, FTS5 + LIKE Chinese search, and health report', async () => {
  await withWardrobeFixture(async ({ baseUrl, assetId }) => {
    const oldDate = new Date(Date.now() - 100 * 86_400_000).toISOString();
    const fresh = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '月光缎面衬衫', category: '上衣', assetId, material: '真丝', tags: ['法式'] }),
    });
    const idleItem = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '焦糖灯芯绒半裙',
        category: '下装',
        assetId,
        lastWornAt: oldDate,
        wearCount: 2,
      }),
    });
    const archivedItem = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '旧风衣', category: '外套', assetId }),
    });

    // Archive and check status=archived
    const delRes = await fetch(`${baseUrl}/api/wardrobe/items/${archivedItem.body.data.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 204);
    const archivedList = await jsonReq(baseUrl, '/api/wardrobe/items?status=archived');
    assert.equal(archivedList.status, 200);
    assert.equal(archivedList.body.data.length, 1);
    assert.ok(archivedList.body.data[0].archivedAt);

    // Idle filter: fresh (lastWornAt = null -> lastWornDays = null) MUST NOT be idle!
    const idleList = await jsonReq(baseUrl, '/api/wardrobe/items?status=idle');
    assert.equal(idleList.status, 200);
    assert.equal(idleList.body.data.length, 1);
    assert.equal(idleList.body.data[0].id, idleItem.body.data.id);
    assert.ok(idleList.body.data[0].lastWornDays >= 99);

    // Health endpoint before wear
    const health1 = await jsonReq(baseUrl, '/api/wardrobe/health');
    assert.equal(health1.status, 200);
    assert.equal(health1.body.data.activeCount, 2);
    assert.equal(health1.body.data.idleCount, 1);
    assert.equal(health1.body.data.idleItems.length, 1);
    assert.equal(health1.body.data.categoryDistribution['上衣'], 1);
    assert.equal(health1.body.data.categoryDistribution['下装'], 1);

    // Wear+1 wakes up idle item
    const wornRes = await jsonReq(baseUrl, `/api/wardrobe/items/${idleItem.body.data.id}/wear`, { method: 'POST' });
    assert.equal(wornRes.status, 200);
    assert.equal(wornRes.body.data.wearCount, 3);
    assert.equal(wornRes.body.data.lastWornDays, 0);

    const idleAfterWear = await jsonReq(baseUrl, '/api/wardrobe/items?status=idle');
    assert.equal(idleAfterWear.body.data.length, 0);

    // Restore archived item
    const restoreRes = await jsonReq(baseUrl, `/api/wardrobe/items/${archivedItem.body.data.id}/restore`, { method: 'POST' });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.body.data.archivedAt, null);
    assert.notEqual(restoreRes.body.data.status, 'archived');

    // Search Chinese substring ('衬衫' -> '月光缎面衬衫')
    const searchZh = await jsonReq(baseUrl, `/api/wardrobe/items?q=${encodeURIComponent('衬衫')}`);
    assert.equal(searchZh.status, 200);
    assert.equal(searchZh.body.data.length, 1);
    assert.equal(searchZh.body.data[0].id, fresh.body.data.id);

    // Search with FTS5 syntax-breaking strings must not throw 500
    for (const unsafeQuery of ['18°C', 'C++', '"', 'OR AND NOT *']) {
      const unsafeRes = await jsonReq(baseUrl, `/api/wardrobe/items?q=${encodeURIComponent(unsafeQuery)}`);
      assert.equal(unsafeRes.status, 200);
      assert.ok(Array.isArray(unsafeRes.body.data));
    }
  });
});
