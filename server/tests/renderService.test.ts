import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { RenderService, type CreateTaskRequest } from '../src/render/renderService.js';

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

function taskRequest(f: Awaited<ReturnType<typeof fixture>>, recipe: { id: string; version: number }, extra: Partial<CreateTaskRequest> = {}): CreateTaskRequest {
  return { recipeId: recipe.id, recipeVersion: recipe.version, assetId: f.asset.id, ...extra };
}

test('creates immutable recipe and submits an idempotent task without exposing secrets', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-1' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: { ...workflow, apiKey: 'must-not-be-copied' }, inputs: [{ inputKind: 'reference', assetId: f.asset.id, position: 0, snapshot: { assetId: f.asset.id } }] });
    assert.equal(recipe.name, 'look');
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'key-1', prompt: 'frozen' }));
    const repeated = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'key-1', prompt: 'frozen' }));
    assert.equal(repeated.task.id, created.task.id);
    assert(created.job);
    assert.equal(created.job.status, 'queued');
    assert.equal(created.job.externalJobId, 'prompt-1');
    assert.doesNotMatch(JSON.stringify(created), /secret-key|other-secret/);
  } finally { await f.close(); }
});

test('redacts secrets and server paths from recipe, task, and persisted snapshots', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-redact' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'private', recipe: { '1': { class_type: 'SaveImage', inputs: { password: 'task-secret', filename: '/srv/output.png' } }, apiKey: 'recipe-secret', accessToken: 'recipe-access-token', token: 'recipe-token', path: '/srv/private/file.png', url: 'file:///srv/private/file.png', safe: 'value' }, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'redact-key' }));
    const encoded = JSON.stringify({ recipe, created, database: f.database.prepare('SELECT recipe_json, snapshot_json FROM render_recipes UNION ALL SELECT snapshot_json, snapshot_json FROM tasks').all() });
    assert.doesNotMatch(encoded, /recipe-secret|recipe-access-token|recipe-token|task-secret|bearer-secret|\/srv\//);
    assert.match(encoded, /\[REDACTED\]/);
  } finally { await f.close(); }
});

test('does not mark a completed history with no valid output images as succeeded', async () => {
  const f = await fixture([new Error('connection reset'), jsonResponse({ 'recover-prompt': { status: { status_str: 'success', completed: true }, outputs: {} } })]);
  try {
    const recipe = f.service.createRecipe({ name: 'recover', recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'recover-key' }));
    assert.equal(created.task.status, 'pending');
    const unknown = await f.service.reconcileTask(created.task.id);
    assert.equal(unknown.errorCode, 'unknown_submission');
    const recovered = await f.service.reconcileTask(created.task.id, { promptId: 'recover-prompt' });
    assert.equal(recovered.task.status, 'failed');
    assert.equal(recovered.job?.status, 'failed');
    assert.equal(recovered.retryable, true);
    assert.equal(recovered.outcome, 'temporary');
    assert.equal(recovered.results.length, 0);
  } finally { await f.close(); }
});

test('reuses an identical recipe snapshot and creates a new recipe for a changed snapshot', async () => {
  const f = await fixture([]);
  try {
    const first = f.service.createRecipe({ name: 'repeatable', version: 1, recipe: { workflow, seed: 1 }, inputs: [] });
    const repeated = f.service.createRecipe({ name: 'repeatable', version: 1, recipe: { workflow, seed: 1 }, inputs: [] });
    const changed = f.service.createRecipe({ name: 'repeatable', version: 1, recipe: { workflow, seed: 2 }, inputs: [] });
    assert.equal(repeated.id, first.id);
    assert.notEqual(changed.id, first.id);
  } finally { await f.close(); }
});

test('filters temporary outputs and retries a failed download without failing the task', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'prompt-partial' }),
    jsonResponse({ 'prompt-partial': { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [
      { filename: 'preview.png', subfolder: '', type: 'temp' },
      { filename: 'final.png', subfolder: '', type: 'output' },
      { filename: 'unknown.png', subfolder: '', type: 'mystery' },
    ] } } } }),
    new Error('download temporarily unavailable'),
    jsonResponse({ 'prompt-partial': { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [
      { filename: 'preview.png', subfolder: '', type: 'temp' },
      { filename: 'final.png', subfolder: '', type: 'output' },
      { filename: 'unknown.png', subfolder: '', type: 'mystery' },
    ] } } } }),
    new Response(OUTPUT_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'partial', recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'partial-key' }));
    const first = await f.service.reconcileTask(created.task.id);
    assert.equal(first.task.status, 'running');
    assert.equal(first.results.length, 0);
    const second = await f.service.reconcileTask(created.task.id);
    assert.equal(second.task.status, 'succeeded');
    assert.equal(second.results.length, 1);
    assert.equal(second.results[0]?.snapshot && JSON.stringify(second.results[0].snapshot).includes('final.png'), true);
  } finally { await f.close(); }
});

test('concurrent task creation returns one task when both checks initially miss', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-race' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'race', recipe: { workflow }, inputs: [] });
    const repository = f.service.taskRepository;
    const originalLookup = repository.findTaskByIdempotencyKey.bind(repository);
    let checks = 0;
    repository.findTaskByIdempotencyKey = (key) => checks++ < 2 ? undefined : originalLookup(key);
    const [first, second] = await Promise.all([
      f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'race-key' }),
      f.service.createTask({ recipeId: recipe.id, workflow, idempotencyKey: 'race-key' }),
    ]);
    assert.equal(first.task.id, second.task.id);
    assert.deepEqual(f.database.prepare('SELECT COUNT(*) AS count FROM tasks').get(), { count: 1 });
  } finally { await f.close(); }
});

test('rejects a different task payload for the same idempotency key', async () => {
  const f = await fixture([jsonResponse({ prompt_id: 'prompt-1' })]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: workflow, inputs: [] });
    await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'same-key', seed: 1 }));
    await assert.rejects(() => f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'same-key', seed: 2 })), /idempotency|conflict/i);
  } finally { await f.close(); }
});

test('reconcile downloads completed outputs into generated assets and is idempotent', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'prompt-2' }),
    jsonResponse({ 'prompt-2': { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [{ filename: 'result.png', subfolder: 'out', type: 'output' }] } } } }),
    new Response(OUTPUT_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'key-2' }));
    const first = await f.service.reconcileTask(created.task.id);
    assert.equal(first.task.status, 'succeeded');
    assert.equal(first.results.length, 1);
    const second = await f.service.reconcileTask(created.task.id);
    assert.equal(second.results.length, 1);
    assert.equal(f.service.listResults(created.task.id).length, 1);
    assert.equal(f.service.listAssets().filter((asset) => asset.kind === 'generated').length, 1);
  } finally { await f.close(); }
});

test('does not mark an unrelated queue item as this job', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'job-123' }),
    jsonResponse({ queue_running: [], queue_pending: [['1', 'other-job', { text: 'job-123 appears in unrelated payload' }]] }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'queue-match', recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'queue-match-key' }));
    const result = await f.service.reconcileTask(created.task.id);
    assert.equal(result.retryable, true);
    assert.equal(result.errorCode, 'temporary');
    assert.equal(result.task.status, 'queued');
  } finally { await f.close(); }
});

test('does not reuse a reference asset when generated output has the same SHA', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'prompt-reference-sha' }),
    jsonResponse({ 'prompt-reference-sha': { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'same.png', subfolder: '', type: 'output' }] } } } }),
    new Response(ONE_PIXEL_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'reference-sha', recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'reference-sha-key' }));
    const result = await f.service.reconcileTask(created.task.id);
    assert.equal(result.errorCode, 'output_conflict');
    assert.equal(result.retryable, true);
    assert.equal(result.results.length, 0);
    assert.equal(f.service.listAssets().filter((asset) => asset.kind === 'generated').length, 0);
  } finally { await f.close(); }
});

test('concurrent reconciliation returns one result and keeps the task successful', async () => {
  const f = await fixture([
    jsonResponse({ prompt_id: 'prompt-concurrent' }),
    jsonResponse({ 'prompt-concurrent': { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'same.png', subfolder: '', type: 'output' }] } } } }),
    jsonResponse({ 'prompt-concurrent': { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'same.png', subfolder: '', type: 'output' }] } } } }),
    new Response(OUTPUT_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
    new Response(OUTPUT_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ]);
  try {
    const recipe = f.service.createRecipe({ name: 'concurrent', recipe: workflow, inputs: [] });
    const created = await f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'concurrent-key' }));
    const views = await Promise.all([f.service.reconcileTask(created.task.id), f.service.reconcileTask(created.task.id)]);
    assert.equal(f.service.listResults(created.task.id).length, 1);
    assert.equal(views.every((view) => view.task.status === 'succeeded'), true);
  } finally { await f.close(); }
});

test('4xx submission fails without creating a successful result', async () => {
  const f = await fixture([jsonResponse({ error: 'bad' }, 400)]);
  try {
    const recipe = f.service.createRecipe({ name: 'look', version: 1, recipe: workflow, inputs: [] });
    await assert.rejects(() => f.service.createTask(taskRequest(f, recipe, { idempotencyKey: 'key-3' })), /rejected|ComfyUI/i);
    const task = f.service.findTaskByIdempotencyKey('key-3');
    assert.equal(task?.task.status, 'failed');
    assert.equal(task?.results.length, 0);
  } finally { await f.close(); }
});
