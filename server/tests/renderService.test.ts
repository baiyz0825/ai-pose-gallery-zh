import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { RenderService } from '../src/render/renderService.js';

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const OUTPUT_PNG = Buffer.from(ONE_PIXEL_PNG);
OUTPUT_PNG[OUTPUT_PNG.length - 1] ^= 1;
const workflow = { '1': { class_type: 'SaveImage', inputs: {} } };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function fixture(responses: Array<Response | Error | ((input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>)>) {
  const root = await mkdtemp(path.join(tmpdir(), 'render-service-'));
  const database = createDatabase(':memory:');
  const store = new ContentAddressedStore(root);
  const stored = await store.put(ONE_PIXEL_PNG, 'input.png');
  const asset = new AssetsRepository(database).create({ kind: 'reference', source: 'test', sha256: stored.sha256, mime: stored.mime, extension: stored.extension, byteSize: stored.byteSize, width: stored.width, height: stored.height, storageKey: stored.storageKey, metadataStatus: 'parsed' });
  let index = 0;
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const next = responses[index++];
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(input, init);
    if (!next) throw new Error(`unexpected ComfyUI request ${String(input)}`);
    return next;
  };
  const comfy = new ComfyClient({ baseUrl: 'http://comfy.test', fetch: fetchImpl });
  const service = new RenderService({ database, contentStore: store, comfyClient: comfy });
  return { database, store, asset, service, close: async () => { database.close(); await rm(root, { recursive: true, force: true }); } };
}

test('creates immutable recipe and submits an idempotent task without exposing secrets', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-1' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: { workflow, apiKey: 'must-not-be-copied' }, inputs: [{ inputKind: 'reference', assetId: f.asset.id, position: 0, snapshot: { assetId: f.asset.id } }] });
    assert.equal(recipe.name, 'look');
    const created = await f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'key-1', apiKey: 'secret-key', inputs: { prompt: 'frozen' } });
    const repeated = await f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'key-1', apiKey: 'other-secret', inputs: { prompt: 'frozen' } });
    assert.equal(repeated.task.id, created.task.id);
    assert(created.job);
    assert.equal(created.job.status, 'queued');
    assert.equal(created.job.externalJobId, 'prompt-1');
    assert.doesNotMatch(JSON.stringify(created), /secret-key|other-secret/);
  } finally { await f.close(); }
});

test('rejects a different task payload for the same idempotency key', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-1' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: { workflow }, inputs: [] });
    await f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'same-key', inputs: { seed: 1 } });
    await assert.rejects(() => f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'same-key', inputs: { seed: 2 } }), /idempotency|conflict/i);
  } finally { await f.close(); }
});

test('reconcile downloads completed outputs into generated assets and is idempotent', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'prompt-2' }),
    jsonResponse({ 'prompt-2': { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [{ filename: 'result.png', subfolder: 'out', type: 'output' }] } } } }),
    new Response(OUTPUT_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: { workflow }, inputs: [] });
    const created = await f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'key-2' });
    const first = await f.service.reconcileTask(created.task.id);
    assert.equal(first.task.status, 'succeeded');
    assert.equal(first.results.length, 1);
    const second = await f.service.reconcileTask(created.task.id);
    assert.equal(second.results.length, 1);
    assert.equal(f.service.listResults(created.task.id).length, 1);
    assert.equal(f.service.listAssets().filter((asset) => asset.kind === 'generated').length, 1);
  } finally { await f.close(); }
});

test('4xx submission fails without creating a successful result', async () => {
  const f = await fixture([jsonResponse({ error: 'bad' }, 400)]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: { workflow }, inputs: [] });
    await assert.rejects(() => f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'key-3' }), /rejected|ComfyUI/i);
    const task = f.service.findTaskByIdempotencyKey('key-3');
    assert.equal(task?.task.status, 'failed');
    assert.equal(task?.results.length, 0);
  } finally { await f.close(); }
});
