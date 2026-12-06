import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { createBusinessServer } from '../src/http/server.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { ComfySerialQueue } from '../src/render/comfyQueue.js';
import { SettingsService } from '../src/settings/settingsService.js';
import {
  parseFlorence2Caption,
  samplePngCentralColor,
  SmartImportService,
} from '../src/wardrobe/smartImportService.js';
import { WardrobeService } from '../src/wardrobe/wardrobeService.js';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidRgbaPng(width: number, height: number, r: number, g: number, b: number, a = 255): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const base = y * rowSize;
    raw[base] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const px = base + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function jsonReq(baseUrl: string, route: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

test('samplePngCentralColor & parseFlorence2Caption extract real color and multi-item structured drafts', () => {
  const pinkPng = makeSolidRgbaPng(8, 8, 234, 190, 195);
  const sampled = samplePngCentralColor(pinkPng);
  assert.deepEqual(sampled, { colorHex: '#EABEC3', colorName: '浅粉色' });

  const calibratedCaption =
    'A photo-realistic shoot about a character wearing a white off-the-shoulder sweater, a light pink corduroy skirt, and white sneakers.\n\n' +
    'white shirt, jacket, mini skirt, straw hat, white sneakers, beige jacket, pink skirt, straw bag\n\n' +
    'camera_angle: front, clothing: white off-the-shoulder sweater, beige trench coat, pants: pink corduroy skirt, accessory: straw hat, woven bag, shoes: white sneakers';

  const parsed = parseFlorence2Caption(calibratedCaption, { colorHex: '#DDD5C7', colorName: '自然中性' });
  const categories = parsed.map((p) => p.category);
  assert.ok(categories.includes('外套'));
  assert.ok(categories.includes('上衣'));
  assert.ok(categories.includes('下装'));
  assert.ok(categories.includes('帽子'));
  assert.ok(categories.includes('包袋'));
  assert.ok(categories.includes('鞋履'));
  const skirt = parsed.find((p) => p.category === '下装');
  assert.equal(skirt?.material, '灯芯绒');
  assert.equal(skirt?.colorName, '浅粉色');
});

test('T4.1 Level 1 VLM + InspyrenetRembg cutout, duplicate detection, and commit via HTTP', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-import-vlm-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const wardrobe = new WardrobeService(database);

  const origPng = makeSolidRgbaPng(8, 8, 240, 235, 225);
  const cutoutPng = makeSolidRgbaPng(8, 8, 220, 195, 165);
  const dupPng = makeSolidRgbaPng(8, 8, 90, 120, 160);

  const origStored = await contentStore.put(origPng, 'outfit.png');
  const origAsset = assets.create({
    kind: 'wardrobe',
    source: 'import',
    sha256: origStored.sha256,
    mime: origStored.mime,
    extension: origStored.extension,
    byteSize: origStored.byteSize,
    width: origStored.width,
    height: origStored.height,
    storageKey: origStored.storageKey,
    metadataStatus: 'confirmed',
  });

  const dupStored = await contentStore.put(dupPng, 'dup.png');
  const dupAsset = assets.create({
    kind: 'wardrobe',
    source: 'upload',
    sha256: dupStored.sha256,
    mime: dupStored.mime,
    extension: dupStored.extension,
    byteSize: dupStored.byteSize,
    width: dupStored.width,
    height: dupStored.height,
    storageKey: dupStored.storageKey,
    metadataStatus: 'confirmed',
  });
  const existingItem = wardrobe.create({ name: '藏青西装', category: '外套', assetId: dupAsset.id });

  // Mock ComfyUI + VLM HTTP server
  let promptSeq = 0;
  const mockServer = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/upload/image' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'uploaded_garment.png', subfolder: '', type: 'input' }));
      return;
    }
    if (url === '/prompt' && req.method === 'POST') {
      promptSeq += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `rembg-${promptSeq}` }));
      return;
    }
    if (url.startsWith('/history/')) {
      const pid = url.split('/').at(-1)!;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          [pid]: {
            status: { status_str: 'success', completed: true },
            outputs: { '3': { images: [{ filename: `${pid}.png`, subfolder: 'atelier', type: 'output' }] } },
          },
        }),
      );
      return;
    }
    if (url.startsWith('/view?')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(cutoutPng);
      return;
    }
    if (url === '/v1/chat/completions' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  {
                    name: '米杏风衣外套',
                    category: '外套',
                    season: '春秋',
                    colorName: '米杏色',
                    colorHex: '#E3D7C3',
                    material: '斜纹棉',
                    tags: ['通勤', '风衣'],
                    confidence: 94,
                  },
                  {
                    name: '白色荷叶边针织衫',
                    category: '上衣',
                    season: '春秋',
                    colorName: '象牙白',
                    colorHex: '#F6F4EE',
                    material: '针织',
                    tags: ['温柔', '针织'],
                    confidence: 92,
                  },
                ]),
              },
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const mAddr = mockServer.address();
  const mockBase = `http://127.0.0.1:${typeof mAddr === 'object' && mAddr ? mAddr.port : 0}`;

  const settings = new SettingsService(database);
  settings.update({ comfyEndpoint: mockBase, vlmEndpoint: `${mockBase}/v1`, vlmApiKey: 'sk-vlm-test' });

  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const sAddr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof sAddr === 'object' && sAddr ? sAddr.port : 0}`;

  try {
    const analyzeRes = await jsonReq(baseUrl, '/api/wardrobe/import/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetIds: [origAsset.id, dupAsset.id] }),
    });
    assert.equal(analyzeRes.status, 200);
    assert.equal(analyzeRes.body.data.mode, 'vlm');
    assert.equal(analyzeRes.body.data.drafts.length, 4);

    const firstDraft = analyzeRes.body.data.drafts[0];
    assert.equal(firstDraft.name, '米杏风衣外套');
    assert.ok(firstDraft.cutoutAssetId);
    assert.equal(firstDraft.imageUrl, `/api/assets/${firstDraft.cutoutAssetId}/content`);
    assert.equal(firstDraft.duplicate, false);

    const dupDraft = analyzeRes.body.data.drafts[2];
    assert.equal(dupDraft.duplicate, true);
    assert.equal(dupDraft.duplicateItemId, existingItem.id);

    const commitRes = await jsonReq(baseUrl, '/api/wardrobe/import/commit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: analyzeRes.body.data.sessionId,
        items: analyzeRes.body.data.drafts.slice(0, 2).map((d: any) => ({
          name: d.name,
          category: d.category,
          season: d.season,
          assetId: d.assetId,
          cutoutAssetId: d.cutoutAssetId,
          colorHex: d.colorHex,
          colorName: d.colorName,
          material: d.material,
          tags: d.tags,
        })),
      }),
    });
    assert.equal(commitRes.status, 201);
    assert.equal(commitRes.body.data.items.length, 2);
    assert.equal(commitRes.body.data.items[0].currentVersion.cutoutAssetId, firstDraft.cutoutAssetId);

    const sessionRow = database
      .prepare('SELECT status FROM import_sessions WHERE id = ?')
      .get(analyzeRes.body.data.sessionId) as { status: string };
    assert.equal(sessionRow.status, 'committed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('T4.1 Level 2 Florence2 parsing + ComfySerialQueue serialization and Level 3 fallback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-import-fl2-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);

  const navyPng = makeSolidRgbaPng(8, 8, 40, 52, 75);
  const stored = await contentStore.put(navyPng, 'coat.png');
  const asset = assets.create({
    kind: 'wardrobe',
    source: 'import',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: stored.width,
    height: stored.height,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  // 1. Test Level 2 (ComfyUI Rembg + Florence2, no VLM) + serial mutex lock proof
  const comfyQueue = new ComfySerialQueue();
  let activeComfyCalls = 0;
  let maxConcurrentComfyCalls = 0;
  const submittedNodes: string[] = [];

  const comfyClient = new ComfyClient({
    baseUrl: 'http://comfy.test',
    fetch: async (input, init) => {
      activeComfyCalls += 1;
      maxConcurrentComfyCalls = Math.max(maxConcurrentComfyCalls, activeComfyCalls);
      await new Promise((r) => setTimeout(r, 10));
      try {
        const url = String(input);
        if (url.endsWith('/upload/image')) {
          return new Response(JSON.stringify({ name: 'fl2_input.png', subfolder: '', type: 'input' }), {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.endsWith('/prompt')) {
          const parsed = JSON.parse(String(init?.body));
          const promptGraph = parsed.prompt as Record<string, { class_type: string }>;
          const isFlorence2 = Object.values(promptGraph).some((n) => n.class_type === 'Florence2Run');
          submittedNodes.push(isFlorence2 ? 'florence2' : 'rembg');
          return new Response(JSON.stringify({ prompt_id: isFlorence2 ? 'fl2-1' : 'rembg-1' }), {
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('/history/')) {
          const pid = url.split('/').at(-1)!;
          if (pid === 'fl2-1') {
            return new Response(
              JSON.stringify({
                [pid]: {
                  status: { status_str: 'success', completed: true },
                  outputs: {
                    '4': {
                      text: [
                        'A photo of a navy wool coat and grey trousers.\n\nnavy coat, grey trousers\n\nclothing: navy wool coat, pants: grey trousers',
                      ],
                    },
                  },
                },
              }),
              { headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              [pid]: {
                status: { status_str: 'success', completed: true },
                outputs: { '3': { images: [{ filename: 'cutout.png', subfolder: 'atelier', type: 'output' }] } },
              },
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/view?')) {
          return new Response(new Uint8Array(navyPng), { headers: { 'content-type': 'image/png' } });
        }
        return new Response('{}', { status: 404 });
      } finally {
        activeComfyCalls -= 1;
      }
    },
  });

  const serviceFl2 = new SmartImportService({
    database,
    contentStore,
    getComfyClient: () => comfyClient,
    comfyQueue,
    pollIntervalMs: 5,
  });

  const fl2Res = await serviceFl2.analyze({ assetIds: [asset.id] });
  assert.equal(fl2Res.mode, 'florence2');
  assert.equal(maxConcurrentComfyCalls, 1);
  assert.deepEqual(submittedNodes, ['rembg', 'florence2']);
  assert.ok(fl2Res.drafts.some((d) => d.category === '外套' && d.colorName === '藏青色'));
  assert.ok(fl2Res.drafts.some((d) => d.category === '下装' && d.colorName === '燕麦灰'));

  // 2. Test Level 3 fallback (no ComfyUI & no VLM) -> samples central PNG pixel color cleanly
  const serviceFallback = new SmartImportService({
    database,
    contentStore,
    getComfyClient: () => undefined,
    comfyQueue,
  });

  const fallbackRes = await serviceFallback.analyze({ assetIds: [asset.id] });
  assert.equal(fallbackRes.mode, 'fallback');
  assert.equal(fallbackRes.drafts.length, 1);
  assert.equal(fallbackRes.drafts[0]!.cutoutAssetId, null);
  assert.equal(fallbackRes.drafts[0]!.colorHex, '#28344B');
  assert.equal(fallbackRes.drafts[0]!.colorName, '藏青色');
  assert.equal(fallbackRes.drafts[0]!.confidence, 70);
  assert.deepEqual(fallbackRes.drafts[0]!.tags, ['待确认', '本地录入']);

  database.close();
  await rm(root, { recursive: true, force: true });
});
