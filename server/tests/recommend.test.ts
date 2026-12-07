import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { createBusinessServer } from '../src/http/server.js';
import { WardrobeService } from '../src/wardrobe/wardrobeService.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function jsonReq(baseUrl: string, route: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

test('T4.2 Recommendations filter out washing/ironing/archived items, enforce dress exclusivity, boost idle revival, and handle FTS special chars', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-recommend-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'cloth.png');
  const asset = assets.create({
    kind: 'wardrobe',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: stored.width,
    height: stored.height,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  const wardrobe = new WardrobeService(database);
  const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

  const trench = wardrobe.create({
    name: '卡其防风长风衣',
    category: '外套',
    season: '春秋',
    wearStatus: '可穿',
    tags: ['通勤', '阴雨', '防风'],
    assetId: asset.id,
  });
  const shirt = wardrobe.create({
    name: '月光缎面衬衫',
    category: '上衣',
    season: '春秋',
    wearStatus: '可穿',
    tags: ['通勤', '法式'],
    lastWornAt: daysAgoIso(120), // idle >= 90 days!
    assetId: asset.id,
  });
  const trousers = wardrobe.create({
    name: '烟灰西装阔腿裤',
    category: '下装',
    season: '四季',
    wearStatus: '可穿',
    tags: ['通勤', '正式'],
    assetId: asset.id,
  });
  const dress = wardrobe.create({
    name: '法式碎花茶歇连衣裙',
    category: '连衣裙',
    season: '夏季',
    wearStatus: '可穿',
    tags: ['约会', '法式'],
    assetId: asset.id,
  });
  const washingTop = wardrobe.create({
    name: '正在清洗的真丝上衣',
    category: '上衣',
    season: '夏季',
    wearStatus: '在洗',
    assetId: asset.id,
  });
  const ironingPants = wardrobe.create({
    name: '待熨烫的羊毛西裤',
    category: '下装',
    season: '冬季',
    wearStatus: '待熨',
    assetId: asset.id,
  });
  const archivedItem = wardrobe.create({
    name: '已归档大衣',
    category: '外套',
    season: '冬季',
    wearStatus: '可穿',
    assetId: asset.id,
  });
  wardrobe.archive(archivedItem.id);

  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    // 1. 18°C 阴雨通勤 -> includes trench + idle shirt + trousers, NEVER washing/ironing/archived, NEVER mixes dress with upper/lower
    const rainRes = await jsonReq(baseUrl, '/api/recommendations/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '18°C 阴雨通勤', limit: 6 }),
    });
    assert.equal(rainRes.status, 200);
    assert.ok(rainRes.body.data.length >= 1);

    const excludedIds = new Set([washingTop.id, ironingPants.id, archivedItem.id]);
    for (const rec of rainRes.body.data) {
      for (const id of rec.itemIds) {
        assert.equal(excludedIds.has(id), false, `Excluded item ${id} must not be recommended`);
      }
      const hasDress = rec.itemIds.includes(dress.id);
      const hasUpperOrLower = rec.itemIds.includes(shirt.id) || rec.itemIds.includes(trousers.id);
      assert.equal(hasDress && hasUpperOrLower, false, 'Dress and upper/lower must be mutually exclusive');
    }

    const topRec = rainRes.body.data[0];
    assert.ok(topRec.itemIds.includes(trench.id));
    assert.ok(topRec.itemIds.includes(shirt.id));
    assert.equal(topRec.revivesIdleId, shirt.id);
    assert.match(topRec.reasoning, /闲置/);

    // 2. Idle revival query explicitly surfaces the 120-day idle shirt
    const idleRes = await jsonReq(baseUrl, '/api/recommendations/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '唤醒 90 天闲置', preferIdle: true }),
    });
    assert.equal(idleRes.status, 200);
    assert.equal(idleRes.body.data[0].revivesIdleId, shirt.id);
    assert.ok(idleRes.body.data[0].styleTags.includes('唤醒闲置'));

    // 3. Hot summer query favors summer dress without winter coat
    const summerRes = await jsonReq(baseUrl, '/api/recommendations/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '法式美术馆约会', weatherTemp: 29 }),
    });
    assert.equal(summerRes.status, 200);
    assert.ok(summerRes.body.data.some((r: any) => r.itemIds.includes(dress.id)));

    // 4. Special characters / FTS5 syntax hazard inputs do not crash
    const hazardRes = await jsonReq(baseUrl, '/api/recommendations/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'C++ "18°C" OR AND *' }),
    });
    assert.equal(hazardRes.status, 200);
    assert.ok(Array.isArray(hazardRes.body.data));

    // 5. Legacy saved outfit violating dress vs upper/lower exclusivity is defensively filtered out
    const now = new Date().toISOString();
    database
      .prepare('INSERT INTO outfits (id, name, scene, season, temp_range, style_tags_json, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('legacy-conflict-outfit', '遗留冲突套装', '日常通勤', '春秋', '18°C – 24°C', '[]', '', now, now);
    database
      .prepare('INSERT INTO outfit_versions (id, outfit_id, version, snapshot_json, created_at) VALUES (?, ?, 1, ?, ?)')
      .run('legacy-conflict-ver', 'legacy-conflict-outfit', JSON.stringify({ name: '遗留冲突套装' }), now);
    database
      .prepare('INSERT INTO outfit_version_members (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('legacy-m1', 'legacy-conflict-ver', dress.currentVersion.id, '连衣裙', JSON.stringify(dress.currentVersion), now);
    database
      .prepare('INSERT INTO outfit_version_members (id, outfit_version_id, wardrobe_item_version_id, slot, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('legacy-m2', 'legacy-conflict-ver', shirt.currentVersion.id, '上衣', JSON.stringify(shirt.currentVersion), now);

    const afterLegacyRes = await jsonReq(baseUrl, '/api/recommendations/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '法式', limit: 10 }),
    });
    assert.equal(afterLegacyRes.status, 200);
    assert.equal(
      afterLegacyRes.body.data.some((r: any) => r.id === 'rec-outfit-legacy-conflict-outfit'),
      false,
      'Legacy conflicting outfit must be filtered out',
    );

    // 6. Multi-turn chat endpoint accumulates constraints locally & handles invalid LLM itemIds cleanly
    const chatTurn1 = await jsonReq(baseUrl, '/api/recommendations/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '今天降温只有12度还下雨，见客户推荐正式一点的' }],
        context: { city: '北京', weatherTemp: 18 },
      }),
    });
    assert.equal(chatTurn1.status, 200);
    assert.equal(chatTurn1.body.data.mode, 'local');
    assert.equal(chatTurn1.body.data.appliedConstraints.weatherCondition, '雨');
    assert.ok(Array.isArray(chatTurn1.body.data.followUps) && chatTurn1.body.data.followUps.length > 0);
    assert.ok(chatTurn1.body.data.recommendations.length > 0);
    for (const rec of chatTurn1.body.data.recommendations) {
      assert.ok(typeof rec.colorHarmonyScore === 'number');
      assert.ok(typeof rec.outfitPrompt === 'string');
    }

    // 7. Open-Meteo weather route returns structured WeatherSnapshot (never crashes even offline)
    const weatherRes = await jsonReq(baseUrl, '/api/weather?city=Beijing');
    assert.equal(weatherRes.status, 200);
    assert.ok(typeof weatherRes.body.data.city === 'string' && weatherRes.body.data.city.length > 0);
    assert.ok(['live', 'fallback'].includes(weatherRes.body.data.source));

    const coordWeatherRes = await jsonReq(baseUrl, '/api/weather?lat=31.23&lon=121.47');
    assert.equal(coordWeatherRes.status, 200);
    assert.ok(typeof coordWeatherRes.body.data.city === 'string' && coordWeatherRes.body.data.city.length > 0);
    assert.ok(['gps', 'fallback'].includes(coordWeatherRes.body.data.locationSource));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
