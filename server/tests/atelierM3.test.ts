import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { createBusinessServer } from '../src/http/server.js';
import { getIsoWeekKey } from '../src/render/renderService.js';
import {
  DEFAULT_PORTRAIT_REF,
  DEFAULT_POSE_REF,
  maskApiKey,
  SettingsService,
} from '../src/settings/settingsService.js';
import { WardrobeService } from '../src/wardrobe/wardrobeService.js';
import { OutfitService } from '../src/outfit/outfitService.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function jsonReq(baseUrl: string, route: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

test('T1.6 Inspirations CRUD and filtering work via HTTP', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-m3-insp-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'tryon.png');
  const asset = assets.create({
    kind: 'generated',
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

  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    const created1 = await jsonReq(baseUrl, '/api/inspirations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '通勤风衣成片',
        assetId: asset.id,
        scene: '日常通勤',
        date: '2026-12-06',
        calendarDay: 6,
        itemIds: ['item-1', 'item-2'],
        poseLabel: '站姿正面',
        portraitLabel: '短发标准款',
        quality: '标准画质',
        seed: '20261031',
        favorite: true,
      }),
    });
    assert.equal(created1.status, 201);
    assert.equal(created1.body.data.title, '通勤风衣成片');
    assert.equal(created1.body.data.favorite, true);
    assert.equal(created1.body.data.assetContentUrl, `/api/assets/${asset.id}/content`);

    const created2 = await jsonReq(baseUrl, '/api/inspirations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '周末针织约会',
        assetId: asset.id,
        scene: '约会出游',
        favorite: false,
      }),
    });
    assert.equal(created2.status, 201);

    const favList = await jsonReq(baseUrl, '/api/inspirations?favorite=true');
    assert.equal(favList.status, 200);
    assert.equal(favList.body.data.length, 1);
    assert.equal(favList.body.data[0].id, created1.body.data.id);

    const searchList = await jsonReq(baseUrl, '/api/inspirations?scene=%E7%BA%A6%E4%BC%9A&q=%E9%92%88%E7%BB%87');
    assert.equal(searchList.status, 200);
    assert.equal(searchList.body.data.length, 1);
    assert.equal(searchList.body.data[0].id, created2.body.data.id);

    const patched = await jsonReq(baseUrl, `/api/inspirations/${created2.body.data.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '美术馆约会', favorite: true, calendarDay: 12 }),
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.title, '美术馆约会');
    assert.equal(patched.body.data.favorite, true);
    assert.equal(patched.body.data.calendarDay, 12);

    const deleted = await jsonReq(baseUrl, `/api/inspirations/${created1.body.data.id}`, { method: 'DELETE' });
    assert.equal(deleted.status, 204);

    const missingDelete = await jsonReq(baseUrl, `/api/inspirations/${created1.body.data.id}`, { method: 'DELETE' });
    assert.equal(missingDelete.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('T1.6 Calendar upsert updates wear_count transactionally without double-counting metadata edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-m3-cal-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'garment.png');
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
  const top = wardrobe.create({ name: '白衬衫', category: '上衣', assetId: asset.id });
  const skirt = wardrobe.create({ name: '百褶裙', category: '下装', assetId: asset.id });
  const outfits = new OutfitService(database);
  const outfit = outfits.create({
    name: '初冬通勤套',
    members: [
      { slot: '上衣', wardrobeItemVersionId: top.currentVersion.id },
      { slot: '下装', wardrobeItemVersionId: skirt.currentVersion.id },
    ],
  });

  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    // Reject invalid calendar date
    const invalidDate = await jsonReq(baseUrl, '/api/calendar/2026-02-30', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '无效日期', itemIds: [top.id] }),
    });
    assert.equal(invalidDate.status, 422);

    // First log on 2026-12-06 -> increments wear_count on top, skirt, and outfit
    const log1 = await jsonReq(baseUrl, '/api/calendar/2026-12-06', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '初冬通勤套',
        itemIds: [top.id, skirt.id],
        outfitId: outfit.id,
        tryOnAssetId: asset.id,
        weather: '14°C 晴',
      }),
    });
    assert.equal(log1.status, 200);
    assert.equal(log1.body.data.tryOnImageUrl, `/api/assets/${asset.id}/content`);

    assert.equal(wardrobe.find(top.id)?.wearCount, 1);
    assert.equal(wardrobe.find(skirt.id)?.wearCount, 1);
    assert.equal(outfits.find(outfit.id)?.wearCount, 1);
    assert.equal(outfits.find(outfit.id)?.lastWornDate, '2026-12-06');

    // Update weather & name only (same outfitId & itemIds) -> must NOT double-increment wear_count
    const logEditMeta = await jsonReq(baseUrl, '/api/calendar/2026-12-06', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '初冬通勤套（更新）',
        itemIds: [skirt.id, top.id],
        outfitId: outfit.id,
        weather: '12°C 微风',
      }),
    });
    assert.equal(logEditMeta.status, 200);
    assert.equal(logEditMeta.body.data.weather, '12°C 微风');
    assert.equal(wardrobe.find(top.id)?.wearCount, 1);
    assert.equal(outfits.find(outfit.id)?.wearCount, 1);

    // Change itemIds -> increments wear_count again
    const logChangeItems = await jsonReq(baseUrl, '/api/calendar/2026-12-06', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '单穿上衣',
        itemIds: [top.id],
      }),
    });
    assert.equal(logChangeItems.status, 200);
    assert.equal(wardrobe.find(top.id)?.wearCount, 2);

    const monthMap = await jsonReq(baseUrl, '/api/calendar?month=2026-12');
    assert.equal(monthMap.status, 200);
    assert.equal(monthMap.body.data['2026-12-06'].weather, '');
    assert.equal(monthMap.body.data['2026-12-06'].name, '单穿上衣');

    const del = await jsonReq(baseUrl, '/api/calendar/2026-12-06', { method: 'DELETE' });
    assert.equal(del.status, 204);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('T1.6 References, Settings (API key masking & connection test), and Credits ledger work end-to-end', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-m3-set-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'portrait.png');
  const asset = assets.create({
    kind: 'reference',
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

  // Start mock remote ComfyUI + VLM HTTP server for test-connection
  let receivedAuthHeader = '';
  const mockRemote = createServer((req, res) => {
    if (req.url === '/system_stats') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ system: { comfyui_version: '0.44.0' }, devices: [{ name: 'cuda:0 Tesla V100-SXM2-16GB' }] }));
      return;
    }
    if (req.url === '/v1/models') {
      receivedAuthHeader = String(req.headers.authorization ?? '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'qwen-vl-max' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => mockRemote.listen(0, '127.0.0.1', () => resolve()));
  const remoteAddr = mockRemote.address();
  const remoteBase = `http://127.0.0.1:${typeof remoteAddr === 'object' && remoteAddr ? remoteAddr.port : 0}`;

  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    // 1. Default settings
    const initialSettings = await jsonReq(baseUrl, '/api/settings');
    assert.equal(initialSettings.status, 200);
    assert.equal(initialSettings.body.data.defaultPortraitRef, DEFAULT_PORTRAIT_REF);
    assert.equal(initialSettings.body.data.defaultPoseRef, DEFAULT_POSE_REF);
    assert.equal(initialSettings.body.data.renderDispatchMode, 'background');
    assert.equal(initialSettings.body.data.hasVlmKey, false);

    // 2. Save settings with VLM key & advancedProviders -> verify masking & preservation
    const updatedSettings = await jsonReq(baseUrl, '/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        weeklyBudget: 45,
        renderDispatchMode: 'foreground',
        vlmEndpoint: `${remoteBase}/v1`,
        vlmApiKey: 'sk-secret-atelier-9876',
        comfyEndpoint: remoteBase,
        advancedProviders: { activeProvider: 'comfyui' },
      }),
    });
    assert.equal(updatedSettings.status, 200);
    assert.equal(updatedSettings.body.data.renderDispatchMode, 'foreground');
    assert.equal(updatedSettings.body.data.hasVlmKey, true);
    assert.equal(updatedSettings.body.data.vlmApiKeyMasked, 'sk-s****9876');
    assert.equal(updatedSettings.body.data.vlmApiKey, undefined);
    assert.equal(updatedSettings.body.data.weeklyBudget, 45);
    assert.deepEqual(updatedSettings.body.data.advancedProviders, { activeProvider: 'comfyui' });

    // Omitting vlmApiKey preserves existing key
    const updatedWithoutKey = await jsonReq(baseUrl, '/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notifyDone: false }),
    });
    assert.equal(updatedWithoutKey.status, 200);
    assert.equal(updatedWithoutKey.body.data.hasVlmKey, true);
    assert.equal(updatedWithoutKey.body.data.notifyDone, false);

    // 3. Test connections (VLM uses stored key when omitted and never echoes it)
    const comfyTest = await jsonReq(baseUrl, '/api/settings/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'comfyui', endpoint: remoteBase }),
    });
    assert.equal(comfyTest.status, 200);
    assert.equal(comfyTest.body.data.ok, true);
    assert.match(comfyTest.body.data.info, /0\.44\.0/);

    const vlmTest = await jsonReq(baseUrl, '/api/settings/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: 'vlm', endpoint: `${remoteBase}/v1` }),
    });
    assert.equal(vlmTest.status, 200);
    assert.equal(vlmTest.body.data.ok, true);
    assert.equal(receivedAuthHeader, 'Bearer sk-secret-atelier-9876');
    assert.equal(vlmTest.body.data.info.includes('9876'), false);

    // Clearing vlmApiKey with empty string
    const clearedKey = await jsonReq(baseUrl, '/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ vlmApiKey: '' }),
    });
    assert.equal(clearedKey.status, 200);
    assert.equal(clearedKey.body.data.hasVlmKey, false);

    // 4. References create with setAsDefault, favorite toggle, and delete fallback
    const refCreate = await jsonReq(baseUrl, '/api/references', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'portraits',
        title: '我的默认人像',
        assetId: asset.id,
        setAsDefault: true,
      }),
    });
    assert.equal(refCreate.status, 201);
    const refId = refCreate.body.data.id;
    assert.equal(refCreate.body.data.isDefault, true);

    const favOn = await jsonReq(baseUrl, `/api/references/${encodeURIComponent(`user:${refId}`)}/favorite`, {
      method: 'POST',
    });
    assert.equal(favOn.status, 200);
    assert.equal(favOn.body.data.favorite, true);

    const refList = await jsonReq(baseUrl, '/api/references?kind=portraits');
    assert.equal(refList.status, 200);
    assert.equal(refList.body.data.items.length, 1);
    assert.equal(refList.body.data.defaults.portraitRef, `user:${refId}`);
    assert.deepEqual(refList.body.data.favoriteKeys, [`user:${refId}`]);

    const refDel = await jsonReq(baseUrl, `/api/references/${refId}`, { method: 'DELETE' });
    assert.equal(refDel.status, 204);

    const afterDelSettings = await jsonReq(baseUrl, '/api/settings');
    assert.equal(afterDelSettings.body.data.defaultPortraitRef, DEFAULT_PORTRAIT_REF);

    // 5. Credits overview reflects ledger entries in current ISO week
    const weekKey = getIsoWeekKey();
    database
      .prepare('INSERT INTO credit_ledger (id, week_key, delta, reason, task_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run('led-1', weekKey, -4, 'render_charge', new Date().toISOString());
    database
      .prepare('INSERT INTO credit_ledger (id, week_key, delta, reason, task_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .run('led-2', weekKey, 1, 'render_refund', new Date().toISOString());

    const creditsRes = await jsonReq(baseUrl, '/api/credits');
    assert.equal(creditsRes.status, 200);
    assert.equal(creditsRes.body.data.weekKey, weekKey);
    assert.equal(creditsRes.body.data.weeklyBudget, 45);
    assert.equal(creditsRes.body.data.usedCredits, 3);
    assert.equal(creditsRes.body.data.remainingCredits, 42);
    assert.equal(creditsRes.body.data.recentLedger.length, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockRemote.close(() => resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('SettingsService maskApiKey handles edge lengths and testConnection scopes stored vlmApiKey to matching origin & path', async () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey('   '), '');
  assert.equal(maskApiKey('ab'), '****');
  assert.equal(maskApiKey('abcd'), '****');
  assert.equal(maskApiKey('12345678'), '12****78');
  assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-1****cdef');

  const database = createDatabase(':memory:');
  const observedAuths: Array<{ url: string; auth: string | null }> = [];
  const settings = new SettingsService(database, async (input, init) => {
    const headers = new Headers(init?.headers);
    observedAuths.push({ url: String(input), auth: headers.get('authorization') });
    return new Response(JSON.stringify({ data: [{ id: 'test-model' }] }), {
      headers: { 'content-type': 'application/json' },
    });
  });

  try {
    const saved = settings.update({
      vlmEndpoint: 'https://vlm.example.com/v1?ignored=1#frag',
      vlmApiKey: 'sk-super-secret-9999',
    });
    assert.equal(saved.vlmEndpoint, 'https://vlm.example.com/v1');
    assert.equal(saved.vlmApiKeyMasked, 'sk-s****9999');

    // Same origin + same normalized path -> stored key IS attached
    await settings.testConnection({ target: 'vlm', endpoint: 'https://vlm.example.com/v1/' });
    // Different origin -> stored key MUST NOT be leaked
    await settings.testConnection({ target: 'vlm', endpoint: 'https://evil.attacker.example/v1' });
    // Same origin, different path -> stored key MUST NOT be leaked
    await settings.testConnection({ target: 'vlm', endpoint: 'https://vlm.example.com/other-path' });

    assert.equal(observedAuths[0]?.auth, 'Bearer sk-super-secret-9999');
    assert.equal(observedAuths[1]?.auth, null);
    assert.equal(observedAuths[2]?.auth, null);
  } finally {
    database.close();
  }
});

test('regression(gate2 BUG-G2-01): SettingsService.update purges vlmApiKey on vlmEndpoint origin change and preserves on same-origin or simultaneous replacement', async () => {
  const database = createDatabase(':memory:');
  const observedAuths: Array<{ url: string; auth: string | null }> = [];
  const settings = new SettingsService(database, async (input, init) => {
    const headers = new Headers(init?.headers);
    observedAuths.push({ url: String(input), auth: headers.get('authorization') });
    return new Response(JSON.stringify({ data: [{ id: 'model-x' }] }), {
      headers: { 'content-type': 'application/json' },
    });
  });

  try {
    // 1. Configure Origin A with key
    const initial = settings.update({
      vlmEndpoint: 'https://vlm-a.example.com/v1',
      vlmApiKey: 'sk-secret-origin-a',
    });
    assert.equal(initial.hasVlmKey, true);
    assert.equal(initial.vlmApiKeyMasked, 'sk-s****in-a');
    assert.equal(Object.hasOwn(initial, 'vlmKeyOrigin'), false);
    assert.deepEqual(settings.getRawVlmConfig(), {
      endpoint: 'https://vlm-a.example.com/v1',
      apiKey: 'sk-secret-origin-a',
    });

    // Rejects unknown internal field vlmKeyOrigin
    assert.throws(() => settings.update({ vlmKeyOrigin: 'https://evil.example.com' }), /unknown field/i);

    // 2. Same-origin path update retains vlmApiKey
    const sameOrigin = settings.update({
      vlmEndpoint: 'https://vlm-a.example.com/v2',
    });
    assert.equal(sameOrigin.hasVlmKey, true);
    assert.equal(sameOrigin.vlmApiKeyMasked, 'sk-s****in-a');
    assert.equal(settings.getRawVlmConfig().apiKey, 'sk-secret-origin-a');
    await settings.testConnection({ target: 'vlm', endpoint: 'https://vlm-a.example.com/v2' });
    assert.equal(observedAuths.at(-1)?.auth, 'Bearer sk-secret-origin-a');

    // 3. Cross-origin update without vlmApiKey purges Origin A's key completely
    const crossOrigin = settings.update({
      vlmEndpoint: 'https://vlm-b.example.com/v1',
    });
    assert.equal(crossOrigin.vlmEndpoint, 'https://vlm-b.example.com/v1');
    assert.equal(crossOrigin.hasVlmKey, false);
    assert.equal(crossOrigin.vlmApiKeyMasked, '');
    assert.deepEqual(settings.getRawVlmConfig(), {
      endpoint: 'https://vlm-b.example.com/v1',
      apiKey: '',
    });

    await settings.testConnection({ target: 'vlm', endpoint: 'https://vlm-b.example.com/v1' });
    assert.equal(observedAuths.at(-1)?.url, 'https://vlm-b.example.com/v1/models');
    assert.equal(observedAuths.at(-1)?.auth, null);

    // 4. Simultaneous origin change + new vlmApiKey replaces cleanly
    const replaced = settings.update({
      vlmEndpoint: 'https://vlm-c.example.com/v1',
      vlmApiKey: 'sk-secret-origin-c',
    });
    assert.equal(replaced.hasVlmKey, true);
    assert.equal(replaced.vlmApiKeyMasked, 'sk-s****in-c');
    assert.deepEqual(settings.getRawVlmConfig(), {
      endpoint: 'https://vlm-c.example.com/v1',
      apiKey: 'sk-secret-origin-c',
    });
    await settings.testConnection({ target: 'vlm', endpoint: 'https://vlm-c.example.com/v1' });
    assert.equal(observedAuths.at(-1)?.auth, 'Bearer sk-secret-origin-c');
  } finally {
    database.close();
  }
});
