import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { ComfySerialQueue } from '../src/render/comfyQueue.js';
import { BUILTIN_TRYON_RECIPE_ID, DEFAULT_TRYON_PROMPT, RenderService, RenderServiceError } from '../src/render/renderService.js';
import { createBusinessServer } from '../src/http/server.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const OUT_PNG = Buffer.from(PNG);
OUT_PNG[OUT_PNG.length - 1] ^= 9;

async function jsonReq(baseUrl: string, route: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

test('ComfyClient supports interrupt, deleteQueueItems, getSystemStats, and getObjectInfo', async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new ComfyClient({
    baseUrl: 'http://comfy.test',
    fetch: async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      const url = String(input);
      if (url.endsWith('/system_stats')) return new Response(JSON.stringify({ system: { os: 'linux' } }), { headers: { 'content-type': 'application/json' } });
      if (url.includes('/object_info')) return new Response(JSON.stringify({ InspyrenetRembg: { input: {} } }), { headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({}), { headers: { 'content-type': 'application/json' } });
    },
  });

  await client.interrupt();
  await client.deleteQueueItems(['p-1', 'p-2']);
  const stats = await client.getSystemStats();
  const infoAll = await client.getObjectInfo();
  const infoOne = await client.getObjectInfo('InspyrenetRembg');

  assert.equal((stats.system as any).os, 'linux');
  assert.ok(infoAll.InspyrenetRembg);
  assert.ok(infoOne.InspyrenetRembg);
  assert.equal(calls[0]?.url, 'http://comfy.test/interrupt');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[1]?.url, 'http://comfy.test/queue');
  assert.deepEqual(JSON.parse(calls[1]?.body ?? '{}'), { delete: ['p-1', 'p-2'] });
  assert.equal(calls[4]?.url, 'http://comfy.test/object_info/InspyrenetRembg');
});

test('defaults to builtin tryon recipe, injects quality/prompt/seed, resolves canonicalAssetId & wardrobeAssetId, and auto-binds outfit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-enhanced-1-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);

  const makeAsset = async (tag: number, kind: 'reference' | 'wardrobe' = 'wardrobe') => {
    const bytes = Buffer.from(PNG);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] + tag) % 255;
    const stored = await contentStore.put(bytes, `asset-${tag}.png`);
    return assets.create({
      kind,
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
  };

  const portrait = await makeAsset(1, 'reference');
  const pose = await makeAsset(2, 'reference');
  const itemA = await makeAsset(3, 'wardrobe');
  const itemB = await makeAsset(4, 'wardrobe');
  const canonical = await makeAsset(5, 'wardrobe');
  const standalone = await makeAsset(6, 'wardrobe');

  const submittedWorkflows: Array<Record<string, any>> = [];
  let promptSeq = 0;
  const comfyClient = new ComfyClient({
    baseUrl: 'http://comfy.test',
    fetch: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/upload/image')) {
        return new Response(JSON.stringify({ name: `uploaded-${submittedWorkflows.length}.png`, subfolder: '', type: 'input' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/prompt')) {
        promptSeq += 1;
        const parsed = JSON.parse(String(init?.body));
        submittedWorkflows.push(parsed.prompt);
        return new Response(JSON.stringify({ prompt_id: `prompt-${promptSeq}` }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/history/')) {
        const pid = url.split('/').at(-1)!;
        return new Response(
          JSON.stringify({
            [pid]: {
              status: { status_str: 'success', completed: true },
              outputs: { '16': { images: [{ filename: `${pid}.png`, subfolder: '', type: 'output' }] } },
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/view?')) {
        const outBytes = Buffer.from(OUT_PNG);
        outBytes[outBytes.length - 1] ^= promptSeq;
        return new Response(outBytes, { headers: { 'content-type': 'image/png' } });
      }
      if (url.endsWith('/queue')) {
        return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    },
  });

  const server = createBusinessServer({ database, contentStore, comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Queue online status
    const qRes = await jsonReq(baseUrl, '/api/render/queue');
    assert.equal(qRes.status, 200);
    assert.equal(qRes.body.data.online, true);
    assert.equal(qRes.body.data.comfyUrl, 'http://comfy.test');

    // Create two wardrobe items + multi-member outfit with canonicalAssetId
    const w1 = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '衬衫', category: '上衣', assetId: itemA.id }),
    });
    const w2 = await jsonReq(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '半裙', category: '下装', assetId: itemB.id }),
    });
    const outfit = await jsonReq(baseUrl, '/api/outfits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '多件合成套装',
        canonicalAssetId: canonical.id,
        members: [
          { slot: '上衣', wardrobeItemVersionId: w1.body.data.currentVersion.id },
          { slot: '下装', wardrobeItemVersionId: w2.body.data.currentVersion.id },
        ],
      }),
    });
    assert.equal(outfit.status, 201);

    // 1. Render outfit using omitted recipeId/recipeVersion -> defaults to builtin-qwen-2509-tryon-gguf v1 & hd quality (4 credits)
    const t1 = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-hd-1' },
      body: JSON.stringify({
        assetId: portrait.id,
        poseAssetId: pose.id,
        outfitVersionId: outfit.body.data.currentVersion.id,
        outfitId: outfit.body.data.id,
        bindToOutfit: true,
        quality: 'hd',
        seed: 12345,
      }),
    });
    assert.equal(t1.status, 201);
    assert.equal(t1.body.data.task.snapshot.recipeId, BUILTIN_TRYON_RECIPE_ID);
    assert.equal(t1.body.data.quality, 'hd');
    assert.equal(t1.body.data.creditCost, 4);
    assert.equal(t1.body.data.remainingCredits, 26);

    const wf1 = submittedWorkflows[0];
    assert.equal(wf1['10'].inputs.megapixels, 1.35);
    assert.equal(wf1['12'].inputs.prompt, DEFAULT_TRYON_PROMPT);
    assert.equal(wf1['14'].inputs.seed, 12345);
    assert.equal(wf1['14'].inputs.steps, 8);

    // Idempotent retry does not double-charge; changing quality triggers 409 IDEMPOTENCY_CONFLICT
    const t1Retry = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-hd-1' },
      body: JSON.stringify({
        assetId: portrait.id,
        poseAssetId: pose.id,
        outfitVersionId: outfit.body.data.currentVersion.id,
        outfitId: outfit.body.data.id,
        bindToOutfit: true,
        quality: 'hd',
        seed: 12345,
      }),
    });
    assert.equal(t1Retry.status, 201);
    assert.equal(t1Retry.body.data.reused, true);
    assert.equal(t1Retry.body.data.remainingCredits, 26);

    const t1Conflict = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-hd-1' },
      body: JSON.stringify({
        assetId: portrait.id,
        poseAssetId: pose.id,
        outfitVersionId: outfit.body.data.currentVersion.id,
        outfitId: outfit.body.data.id,
        bindToOutfit: true,
        quality: 'fast',
        seed: 12345,
      }),
    });
    assert.equal(t1Conflict.status, 409);

    // Reconcile t1 -> succeeds and binds tryOnAssetId & tryOnMeta to outfit!
    const r1 = await jsonReq(baseUrl, `/api/render/tasks/${t1.body.data.task.id}/reconcile`, { method: 'POST' });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.task.status, 'succeeded');

    const outfitAfter = await jsonReq(baseUrl, `/api/outfits/${outfit.body.data.id}`);
    assert.equal(outfitAfter.body.data.tryOnAssetId, r1.body.data.results[0].assetId);
    assert.equal(outfitAfter.body.data.tryOnResultId, r1.body.data.results[0].id);
    assert.equal(outfitAfter.body.data.tryOnMeta.quality, 'hd');
    assert.equal(outfitAfter.body.data.tryOnMeta.seed, '12345');

    // 2. Render standalone wardrobeAssetId with fast quality & custom prompt
    const t2 = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-fast-2' },
      body: JSON.stringify({
        assetId: portrait.id,
        poseAssetId: pose.id,
        wardrobeAssetId: standalone.id,
        quality: 'fast',
        prompt: '自定义试穿提示词',
      }),
    });
    assert.equal(t2.status, 201);
    assert.equal(t2.body.data.creditCost, 1);
    assert.equal(t2.body.data.remainingCredits, 25);
    assert.equal(submittedWorkflows[1]['10'].inputs.megapixels, 0.7);
    assert.equal(submittedWorkflows[1]['12'].inputs.prompt, '自定义试穿提示词');
    assert.equal(submittedWorkflows[1]['14'].inputs.steps, 4);

    // Reject providing two wardrobe references
    const badCombo = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-bad-combo' },
      body: JSON.stringify({
        assetId: portrait.id,
        poseAssetId: pose.id,
        wardrobeAssetId: standalone.id,
        outfitVersionId: outfit.body.data.currentVersion.id,
      }),
    });
    assert.equal(badCombo.status, 422);

    // List tasks ordered DESC
    const listRes = await jsonReq(baseUrl, '/api/render/tasks?limit=10&offset=0');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 2);
    assert.equal(listRes.body.data[0].task.id, t2.body.data.task.id);
    assert.equal(listRes.body.data[1].task.id, t1.body.data.task.id);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('enforces serial ComfySerialQueue, credit budget 402, cancel + reconcile refund, and dynamic app_settings comfyEndpoint', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-enhanced-2-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'p.png');
  const asset = assets.create({
    kind: 'reference',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: 1,
    height: 1,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  // Start WITHOUT comfyClient
  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Intercept global fetch for dynamic ComfyClient created from app_settings
  const originalFetch = globalThis.fetch;
  let promptCalls = 0;
  let interrupted = 0;
  let deletedQueues: string[][] = [];
  let rejectNextPrompt = false;
  let failHistory = false;

  const mockComfyServerUrl = 'http://dynamic-comfy.local:8188';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(mockComfyServerUrl)) {
      return originalFetch(input, init);
    }
    if (url.endsWith('/queue') && (init?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.endsWith('/queue') && init?.method === 'POST') {
      const parsed = JSON.parse(String(init.body));
      deletedQueues.push(parsed.delete ?? []);
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    }
    if (url.endsWith('/interrupt')) {
      interrupted += 1;
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    }
    if (url.endsWith('/prompt')) {
      if (rejectNextPrompt) {
        rejectNextPrompt = false;
        return new Response(JSON.stringify({ error: 'bad graph' }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      promptCalls += 1;
      return new Response(JSON.stringify({ prompt_id: `dyn-prompt-${promptCalls}` }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/history/')) {
      const pid = url.split('/').at(-1)!;
      if (failHistory) {
        failHistory = false;
        return new Response(
          JSON.stringify({ [pid]: { status: { status_str: 'error', completed: true }, outputs: {} } }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ [pid]: { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'done.png', subfolder: '', type: 'output' }] } } } }),
        { headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('/view?')) {
      return new Response(OUT_PNG, { headers: { 'content-type': 'image/png' } });
    }
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    // Initially unconfigured
    const qOffline = await jsonReq(baseUrl, '/api/render/queue');
    assert.equal(qOffline.status, 200);
    assert.equal(qOffline.body.data.online, false);
    assert.equal(qOffline.body.data.comfyUrl, null);

    // Dynamically configure app_settings.comfyEndpoint & weeklyBudget = 5
    database.prepare("INSERT INTO app_settings (key, value_json) VALUES ('comfyEndpoint', ?)").run(JSON.stringify(mockComfyServerUrl));
    database.prepare("INSERT INTO app_settings (key, value_json) VALUES ('weeklyBudget', ?)").run(JSON.stringify(5));

    const qOnline = await jsonReq(baseUrl, '/api/render/queue');
    assert.equal(qOnline.body.data.online, true);
    assert.equal(qOnline.body.data.comfyUrl, mockComfyServerUrl);

    const recipeRes = await jsonReq(baseUrl, '/api/render/recipes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'dyn-simple', recipe: { '1': { class_type: 'SaveImage', inputs: {} } }, inputs: [] }),
    });
    assert.equal(recipeRes.status, 201);
    const recipe = recipeRes.body.data;

    // 1. Sync 4xx failure refunds immediately (credits remain 5)
    rejectNextPrompt = true;
    const rejected = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'dyn-reject' },
      body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId: asset.id, quality: 'hd' }),
    });
    assert.equal(rejected.status, 422);

    // 2. Task A (hd = 4 credits) acquires queue & becomes queued; remaining = 1
    const taskA = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'dyn-a' },
      body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId: asset.id, quality: 'hd' }),
    });
    assert.equal(taskA.status, 201);
    assert.equal(taskA.body.data.task.status, 'queued');
    assert.equal(taskA.body.data.remainingCredits, 1);
    assert.equal(promptCalls, 1);

    // 3. Trying standard (2 credits) when only 1 remains -> 402 INSUFFICIENT_CREDITS
    const overBudget = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'dyn-over' },
      body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId: asset.id, quality: 'standard' }),
    });
    assert.equal(overBudget.status, 402);
    assert.equal(overBudget.body.error.code, 'INSUFFICIENT_CREDITS');

    // 4. Task B (fast = 1 credit) submitted while Task A is active -> stays pending, does NOT call ComfyUI yet!
    const taskB = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'dyn-b' },
      body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId: asset.id, quality: 'fast' }),
    });
    assert.equal(taskB.status, 201);
    assert.equal(taskB.body.data.task.status, 'pending');
    assert.equal(taskB.body.data.remainingCredits, 0);
    assert.equal(promptCalls, 1);

    // 5. Cancel Task A -> refunds 4 credits (remaining = 4), releases queue -> Task B dispatches in background!
    const cancelledA = await jsonReq(baseUrl, `/api/render/tasks/${taskA.body.data.task.id}/cancel`, { method: 'POST' });
    assert.equal(cancelledA.status, 200);
    assert.equal(cancelledA.body.data.task.status, 'cancelled');
    assert.equal(cancelledA.body.data.remainingCredits, 4);
    assert.deepEqual(deletedQueues[0], ['dyn-prompt-1']);

    // Reconcile on cancelled task short-circuits cleanly with 200 (never 500)
    const reconcileCancelled = await jsonReq(baseUrl, `/api/render/tasks/${taskA.body.data.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconcileCancelled.status, 200);
    assert.equal(reconcileCancelled.body.data.task.status, 'cancelled');

    // Wait briefly for background serial dispatch of Task B
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(promptCalls, 2);
    const taskBAfter = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}`);
    assert.equal(taskBAfter.body.data.task.status, 'queued');

    // 6. Reconcile Task B with Comfy error -> fails and refunds 1 credit (remaining = 5)
    failHistory = true;
    const reconcileFailed = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconcileFailed.status, 422);
    assert.equal(reconcileFailed.body.data.task.status, 'failed');
    assert.equal(reconcileFailed.body.data.remainingCredits, 5);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('ComfySerialQueue runExclusive serializes with active tasks', async () => {
  const queue = new ComfySerialQueue();
  const events: string[] = [];
  assert.equal(queue.tryAcquireTask('render-1'), true);
  events.push('render-1-start');

  const exclusivePromise = queue.runExclusive(async () => {
    events.push('smart-import');
    return 'ok';
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(events, ['render-1-start']);

  queue.releaseTask('render-1');
  const result = await exclusivePromise;
  assert.equal(result, 'ok');
  assert.deepEqual(events, ['render-1-start', 'smart-import']);
  assert.equal(queue.isIdle(), true);
});

test('regression: reconcile during background dispatch waits cleanly without 409, cancel interrupts queue_running tasks & handles reconcile race, and budget/upload errors do not leak 500', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-enhanced-reg-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'reg.png');
  const asset = assets.create({
    kind: 'reference',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: 1,
    height: 1,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  let releaseSecondDispatch: (() => void) | undefined;
  let holdNextUpload = false;
  let failUploadWithNetworkError = false;
  let uploadCalls = 0;
  let interruptCalls = 0;
  let promptCalls = 0;
  let runningPromptId: string | null = null;
  let releaseHistory: (() => void) | undefined;
  let holdHistory = false;

  const comfyClient = new ComfyClient({
    baseUrl: 'http://comfy-reg.test',
    fetch: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/upload/image')) {
        uploadCalls += 1;
        if (failUploadWithNetworkError) {
          throw new Error('ECONNREFUSED');
        }
        if (holdNextUpload) {
          holdNextUpload = false;
          await new Promise<void>((resolve) => {
            releaseSecondDispatch = resolve;
          });
        }
        return new Response(JSON.stringify({ name: `up-${uploadCalls}.png`, subfolder: '', type: 'input' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/prompt')) {
        promptCalls += 1;
        const pid = `reg-prompt-${promptCalls}`;
        runningPromptId = pid;
        return new Response(JSON.stringify({ prompt_id: pid }), { headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/queue') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            queue_running: runningPromptId ? [[0, runningPromptId, {}]] : [],
            queue_pending: [],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/queue') && init?.method === 'POST') {
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/interrupt')) {
        interruptCalls += 1;
        return new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/history/')) {
        const pid = url.split('/').at(-1)!;
        if (holdHistory) {
          holdHistory = false;
          await new Promise<void>((resolve) => {
            releaseHistory = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            [pid]: {
              status: { status_str: 'success', completed: true },
              outputs: { '1': { images: [{ filename: `${pid}.png`, subfolder: '', type: 'output' }] } },
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/view?')) {
        const outBytes = Buffer.from(OUT_PNG);
        outBytes[outBytes.length - 1] ^= 31;
        return new Response(outBytes, { headers: { 'content-type': 'image/png' } });
      }
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    },
  });

  const server = createBusinessServer({ database, contentStore, comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Bug 3a: Upload failure during prepareBusinessWorkflowOnce maps to 503 RENDER_COMFY_UNAVAILABLE (not 500)
    failUploadWithNetworkError = true;
    const uploadErrRes = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'reg-upload-err' },
      body: JSON.stringify({ assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'fast' }),
    });
    assert.equal(uploadErrRes.status, 503);
    assert.equal(uploadErrRes.body.error.code, 'RENDER_COMFY_UNAVAILABLE');
    failUploadWithNetworkError = false;

    // 2. Bug 3b: Insufficient credits checked BEFORE uploadImage
    database.prepare("INSERT INTO app_settings (key, value_json) VALUES ('weeklyBudget', ?)").run(JSON.stringify(3));
    const uploadsBeforeBudgetCheck = uploadCalls;
    const overBudget = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'reg-over-budget' },
      body: JSON.stringify({ assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'hd' }),
    });
    assert.equal(overBudget.status, 402);
    assert.equal(overBudget.body.error.code, 'INSUFFICIENT_CREDITS');
    assert.equal(uploadCalls, uploadsBeforeBudgetCheck);

    // 3. Bug 1 & Bug 2a: Task A starts (DB status = 'queued', ComfyUI queue_running has it),
    // Task B queued behind Task A; cancel Task A interrupts GPU, triggers Task B dispatch;
    // polling Task B reconcile mid-dispatch returns 200 waiting:true (never 409 RENDER_UNKNOWN_SUBMISSION)
    const taskA = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'reg-a' },
      body: JSON.stringify({ assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'fast' }),
    });
    assert.equal(taskA.status, 201);
    assert.equal(taskA.body.data.task.status, 'queued');

    const taskB = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'reg-b' },
      body: JSON.stringify({ assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'fast' }),
    });
    assert.equal(taskB.status, 201);
    assert.equal(taskB.body.data.task.status, 'pending');

    holdNextUpload = true;
    const cancelA = await jsonReq(baseUrl, `/api/render/tasks/${taskA.body.data.task.id}/cancel`, { method: 'POST' });
    assert.equal(cancelA.status, 200);
    assert.equal(cancelA.body.data.task.status, 'cancelled');
    assert.equal(interruptCalls, 1);

    const waitFor = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (!(await predicate())) {
        if (Date.now() > deadline) {
          throw new Error('Timed out waiting for async test condition');
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    // Wait until Task B dispatch pauses at holdNextUpload (or is dispatching)
    await waitFor(() => Boolean(releaseSecondDispatch));
    const reconcileMidDispatch = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}/reconcile`, {
      method: 'POST',
    });
    assert.equal(reconcileMidDispatch.status, 200);
    assert.equal(reconcileMidDispatch.body.data.waiting, true);

    // Release Task B dispatch and wait for it to finish submitting
    releaseSecondDispatch?.();
    let taskBAfter = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}`);
    await waitFor(async () => {
      taskBAfter = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}`);
      return taskBAfter.body.data.task.status === 'queued';
    });
    assert.equal(taskBAfter.body.data.task.status, 'queued');

    // 4. Bug 2b: Concurrent reconcileTask completing Task B as succeeded while cancelTask awaits getQueue
    holdHistory = false;
    let holdQueueCheck = true;
    let releaseQueueCheck: (() => void) | undefined;
    const origFetch = (comfyClient as any).fetchImpl;
    (comfyClient as any).fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/queue') && (init?.method ?? 'GET') === 'GET' && holdQueueCheck) {
        holdQueueCheck = false;
        await new Promise<void>((resolve) => {
          releaseQueueCheck = resolve;
        });
      }
      return origFetch(input, init);
    };

    const cancelRacePromise = jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}/cancel`, { method: 'POST' });
    await waitFor(() => Boolean(releaseQueueCheck));
    const recB = await jsonReq(baseUrl, `/api/render/tasks/${taskB.body.data.task.id}/reconcile`, { method: 'POST' });
    assert.equal(recB.status, 200);
    assert.equal(recB.body.data.task.status, 'succeeded');

    releaseQueueCheck?.();
    const cancelRaceRes = await cancelRacePromise;
    assert.equal(cancelRaceRes.status, 409);
    assert.equal(cancelRaceRes.body.error.code, 'RENDER_TASK_ALREADY_TERMINAL');

    // 5. Bug 2c: Concurrent cancelTask while reconcileTask is awaiting getHistory must not 500
    const taskC = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'reg-c' },
      body: JSON.stringify({ assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'fast' }),
    });
    assert.equal(taskC.status, 201);
    holdHistory = true;
    const recCPromise = jsonReq(baseUrl, `/api/render/tasks/${taskC.body.data.task.id}/reconcile`, { method: 'POST' });
    await waitFor(() => Boolean(releaseHistory));
    const cancelC = await jsonReq(baseUrl, `/api/render/tasks/${taskC.body.data.task.id}/cancel`, { method: 'POST' });
    assert.equal(cancelC.status, 200);
    assert.equal(cancelC.body.data.task.status, 'cancelled');
    releaseHistory?.();
    const recC = await recCPromise;
    assert.equal(recC.status, 200);
    assert.equal(recC.body.data.task.status, 'cancelled');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('regression(gate2): ComfySerialQueue holds exclusiveRunning across waiter handoffs with zero microtask race', async () => {
  const queue = new ComfySerialQueue();
  const events: string[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;

  assert.equal(queue.tryAcquireTask('t1'), true);
  events.push('t1-start');

  const w1Promise = queue.runExclusive(async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    events.push('w1-start');
    assert.equal(queue.tryAcquireTask('t2-during-w1'), false);
    await new Promise((r) => setTimeout(r, 15));
    events.push('w1-end');
    concurrent -= 1;
    return 'w1';
  });

  // Release t1 and in the SAME synchronous turn attempt tryAcquireTask('t2') and a second runExclusive W2
  queue.releaseTask('t1');
  events.push('t1-released');
  const acquiredT2Immediately = queue.tryAcquireTask('t2');
  assert.equal(acquiredT2Immediately, false);

  let w2Promise!: Promise<string>;
  w2Promise = queue.runExclusive(async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    events.push('w2-start');
    assert.equal(queue.tryAcquireTask('t2-during-w2'), false);
    await new Promise((r) => setTimeout(r, 10));
    events.push('w2-end');
    concurrent -= 1;
    return 'w2';
  });

  // Also enqueue 't2' dispatch in the same synchronous turn to verify it never overlaps W1 or W2
  let resolveT2Dispatch!: () => void;
  const t2Done = new Promise<void>((resolve) => {
    resolveT2Dispatch = resolve;
  });
  queue.enqueueTaskDispatch('t2', async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    events.push('t2-start');
    await new Promise((r) => setTimeout(r, 5));
    events.push('t2-end');
    concurrent -= 1;
    queue.releaseTask('t2');
    resolveT2Dispatch();
  });

  const [r1, r2] = await Promise.all([w1Promise, w2Promise]);
  await t2Done;

  assert.equal(r1, 'w1');
  assert.equal(r2, 'w2');
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(events, ['t1-start', 't1-released', 'w1-start', 'w1-end', 'w2-start', 'w2-end', 't2-start', 't2-end']);
  assert.equal(queue.isIdle(), true);
});

test('regression(gate2): concurrent POST /api/render/tasks with same Idempotency-Key never throws 500 even after first advances to queued', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-enhanced-idemp-race-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'idemp.png');
  const asset = assets.create({
    kind: 'reference',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: 1,
    height: 1,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  let uploadCalls = 0;
  let promptCalls = 0;
  let holdFirstUploadBatch = true;
  let releaseUploadBatch: (() => void) | undefined;

  const comfyClient = new ComfyClient({
    baseUrl: 'http://comfy-idemp.test',
    fetch: async (input) => {
      const url = String(input);
      if (url.endsWith('/upload/image')) {
        uploadCalls += 1;
        if (holdFirstUploadBatch && uploadCalls === 1) {
          holdFirstUploadBatch = false;
          await new Promise<void>((resolve) => {
            releaseUploadBatch = resolve;
          });
        }
        return new Response(JSON.stringify({ name: `up-${uploadCalls}.png`, subfolder: '', type: 'input' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/prompt')) {
        promptCalls += 1;
        return new Response(JSON.stringify({ prompt_id: `idemp-prompt-${promptCalls}` }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/queue')) {
        return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    },
  });

  const server = createBusinessServer({ database, contentStore, comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const payload = JSON.stringify({
      assetId: asset.id,
      poseAssetId: asset.id,
      wardrobeAssetId: asset.id,
      quality: 'fast',
    });

    // 1. Overlapping HTTP POSTs sharing Idempotency-Key while prepareBusinessWorkflowOnce is in flight
    const req1 = jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'race-same-key' },
      body: payload,
    });
    const deadline = Date.now() + 2000;
    while (!releaseUploadBatch) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for upload gate');
      await new Promise((r) => setTimeout(r, 5));
    }
    const req2 = jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'race-same-key' },
      body: payload,
    });
    await new Promise((r) => setTimeout(r, 15));
    releaseUploadBatch();

    const [res1, res2] = await Promise.all([req1, req2]);
    assert.equal(res1.status, 201);
    assert.equal(res2.status, 201);
    assert.equal(res1.body.data.task.id, res2.body.data.task.id);
    assert.equal([Boolean(res1.body.data.reused), Boolean(res2.body.data.reused)].filter(Boolean).length, 1);
    assert.equal(uploadCalls, 3);
    assert.equal(promptCalls, 1);

    const ledgerRows = database
      .prepare('SELECT delta FROM credit_ledger WHERE task_id = ?')
      .all(res1.body.data.task.id) as Array<{ delta: number }>;
    assert.equal(ledgerRows.length, 1);
    assert.equal(ledgerRows[0]?.delta, -1);

    // 2. Deterministic TOCTOU: Request 1 has already advanced to 'queued' before Request 2 enters DB transaction
    const renderService = new RenderService({ database, contentStore, comfyClient });
    const repo = renderService.taskRepository;
    const origFind = repo.findTaskByIdempotencyKey.bind(repo);
    let hideOnce = true;
    repo.findTaskByIdempotencyKey = (key: string) => {
      if (hideOnce && key === 'race-same-key') {
        hideOnce = false;
        return undefined;
      }
      return origFind(key);
    };
    const queuedTask = origFind('race-same-key');
    assert(queuedTask);
    assert.equal(queuedTask.status, 'queued');

    const lateSamePayload = await renderService.createTask(
      { assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'fast' },
      'race-same-key',
    );
    assert.equal(lateSamePayload.reused, true);
    assert.equal(lateSamePayload.task.id, queuedTask.id);
    assert.equal(lateSamePayload.task.status, 'queued');

    // Mismatched payload under same TOCTOU race returns 409 IDEMPOTENCY_CONFLICT (not 500)
    hideOnce = true;
    await assert.rejects(
      () =>
        renderService.createTask(
          { assetId: asset.id, poseAssetId: asset.id, wardrobeAssetId: asset.id, quality: 'hd' },
          'race-same-key',
        ),
      (err: unknown) => err instanceof RenderServiceError && err.code === 'IDEMPOTENCY_CONFLICT' && err.status === 409,
    );
    repo.findTaskByIdempotencyKey = origFind;

    // 3. HTTP-level mismatched payload with same Idempotency-Key returns 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'race-same-key' },
      body: JSON.stringify({
        assetId: asset.id,
        poseAssetId: asset.id,
        wardrobeAssetId: asset.id,
        quality: 'hd',
      }),
    });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.body.error.code, 'RENDER_IDEMPOTENCY_CONFLICT');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('poseMode dwpose injects Node 30 DWPreprocessor and preserves Node 10 scaling without breaking default graph', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-dwpose-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const stored = await contentStore.put(PNG, 'pose.png');
  const asset = assets.create({
    kind: 'reference',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: 1,
    height: 1,
    storageKey: stored.storageKey,
    metadataStatus: 'confirmed',
  });

  const submittedWorkflows: Array<Record<string, any>> = [];
  const comfyClient = new ComfyClient({
    baseUrl: 'http://127.0.0.1:8188',
    fetch: async (url, init) => {
      const target = String(url);
      if (target.endsWith('/upload/image')) {
        return new Response(JSON.stringify({ name: 'uploaded.png', subfolder: '', type: 'input' }), { status: 200 });
      }
      if (target.endsWith('/prompt')) {
        submittedWorkflows.push(JSON.parse(String(init?.body ?? '{}')).prompt);
        return new Response(JSON.stringify({ prompt_id: `job-${submittedWorkflows.length}` }), { status: 200 });
      }
      if (target.endsWith('/interrupt')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (target.endsWith('/queue')) {
        return new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const server = createBusinessServer({ database, contentStore, comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const dwRes = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'dwpose-key-1' },
      body: JSON.stringify({
        assetId: asset.id,
        poseAssetId: asset.id,
        wardrobeAssetId: asset.id,
        poseMode: 'dwpose',
        quality: 'standard',
      }),
    });
    assert.equal(dwRes.status, 201);
    const wf = submittedWorkflows[0]!;
    assert.equal(wf['30']?.class_type, 'DWPreprocessor');
    assert.deepEqual(wf['30']?.inputs?.image, ['3', 0]);
    assert.deepEqual(wf['12']?.inputs?.image3, ['30', 0]);
    assert.deepEqual(wf['13']?.inputs?.image3, ['30', 0]);
    assert.deepEqual(wf['10']?.inputs?.image, ['3', 0]);

    const cancelRes = await jsonReq(baseUrl, `/api/render/tasks/${dwRes.body.data.task.id}/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);

    const origRes = await jsonReq(baseUrl, '/api/render/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'orig-key-1' },
      body: JSON.stringify({
        assetId: asset.id,
        poseAssetId: asset.id,
        wardrobeAssetId: asset.id,
        poseMode: 'original',
        quality: 'standard',
      }),
    });
    assert.equal(origRes.status, 201);
    const origWf = submittedWorkflows[1]!;
    assert.equal(origWf['30'], undefined);
    assert.deepEqual(origWf['12']?.inputs?.image3, ['3', 0]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
