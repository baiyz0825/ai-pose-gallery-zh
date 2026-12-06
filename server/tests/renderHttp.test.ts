import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { createBusinessServer } from '../src/http/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('unconfigured ComfyUI returns a stable configuration error without constructing a client', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-unconfigured-'));
  const database = createDatabase(':memory:');
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${base}/api/render/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'unconfigured-key' },
      body: JSON.stringify({ recipeId: 'recipe-1', workflow: {} }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: { code: 'CONFIGURATION_REQUIRED', message: 'ComfyUI endpoint is not configured' },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

function createReferenceAsset(database: ReturnType<typeof createDatabase>): string {
  return new AssetsRepository(database).create({
    kind: 'reference',
    source: 'http-test',
    sha256: 'c'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 1,
    storageKey: 'assets/http-reference.png',
    metadataStatus: 'confirmed',
  }).id;
}

test('malformed render request bodies return stable client errors', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-invalid-'));
  const database = createDatabase(':memory:');
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root), comfyClient: new ComfyClient({ baseUrl: 'http://comfy.test', fetch: async () => new Response('{}') }) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    for (const [pathName, body] of [['recipes', 'null'], ['recipes', JSON.stringify({ name: 'missing-recipe' })], ['tasks', JSON.stringify(null)], ['tasks', JSON.stringify({ recipeId: 'x', workflow: {}, inputs: 'not-array' })]] as const) {
      const response = await fetch(`${base}/api/render/${pathName}`, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'body-key' }, body });
      assert.ok(response.status === 400 || response.status === 422);
      assert.match((await response.json() as any).error.code, /RENDER_|INVALID|IDEMPOTENCY|UNTRUSTED|UNSUPPORTED/);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('unknown reconcile outcome uses a non-success HTTP status', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-unknown-'));
  const database = createDatabase(':memory:');
  const assetId = createReferenceAsset(database);
  const comfyClient = new ComfyClient({ baseUrl: 'http://comfy.test', fetch: async () => { throw new Error('connection reset'); } });
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root), comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const recipeResponse = await fetch(`${base}/api/render/recipes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'unknown-http', recipe: {}, inputs: [] }) });
    const recipe = (await recipeResponse.json() as any).data;
    const taskResponse = await fetch(`${base}/api/render/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'unknown-http-key' }, body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId }) });
    assert.equal(taskResponse.status, 202);
    const task = (await taskResponse.json() as any).data;
    const reconcile = await fetch(`${base}/api/render/tasks/${task.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconcile.status, 409);
    assert.equal((await reconcile.json() as any).error.code, 'RENDER_UNKNOWN_SUBMISSION');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('completed history without output images returns a retryable HTTP outcome', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-empty-output-'));
  const database = createDatabase(':memory:');
  const assetId = createReferenceAsset(database);
  let call = 0;
  const comfyClient = new ComfyClient({ baseUrl: 'http://comfy.test', fetch: async () => {
    call += 1;
    if (call === 1) return new Response(JSON.stringify({ prompt_id: 'empty-output-prompt' }), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ 'empty-output-prompt': { status: { status_str: 'success', completed: true }, outputs: {} } }), { headers: { 'content-type': 'application/json' } });
  } });
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root), comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const recipeResponse = await fetch(`${base}/api/render/recipes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'empty-output-http', recipe: {}, inputs: [] }) });
    const recipe = (await recipeResponse.json() as any).data;
    const taskResponse = await fetch(`${base}/api/render/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'empty-output-http-key' }, body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId }) });
    const task = (await taskResponse.json() as any).data;
    const reconcile = await fetch(`${base}/api/render/tasks/${task.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconcile.status, 503);
    const body = await reconcile.json() as any;
    assert.equal(body.data.task.status, 'failed');
    assert.equal(body.data.retryable, true);
    assert.equal(body.error.code, 'RENDER_TEMPORARY');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('render HTTP routes create, query, reconcile, and return results', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-'));
  const database = createDatabase(':memory:');
  const assetId = createReferenceAsset(database);
  let call = 0;
  const comfyClient = new ComfyClient({ baseUrl: 'http://comfy.test', fetch: async () => {
    call += 1;
    if (call === 1) return new Response(JSON.stringify({ prompt_id: 'http-prompt' }), { headers: { 'content-type': 'application/json' } });
    if (call === 2) return new Response(JSON.stringify({ 'http-prompt': { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }), { headers: { 'content-type': 'application/json' } });
    return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  } });
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root), comfyClient });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const recipeResponse = await fetch(`${base}/api/render/recipes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'http-look', recipe: { '1': { class_type: 'SaveImage', inputs: {} } }, inputs: [] }) });
    assert.equal(recipeResponse.status, 201);
    const recipe = (await recipeResponse.json() as any).data;
    const taskResponse = await fetch(`${base}/api/render/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'http-key' }, body: JSON.stringify({ recipeId: recipe.id, recipeVersion: recipe.version, assetId }) });
    assert.equal(taskResponse.status, 201);
    const task = (await taskResponse.json() as any).data;
    const query = await fetch(`${base}/api/render/tasks/${task.task.id}`);
    assert.equal(query.status, 200);
    const reconciled = await fetch(`${base}/api/render/tasks/${task.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconciled.status, 200);
    assert.equal((await reconciled.json() as any).data.results.length, 1);
    const results = await fetch(`${base}/api/render/tasks/${task.task.id}/results`);
    assert.equal(results.status, 200);
    assert.equal((await results.json() as any).data.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
