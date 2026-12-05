import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { RenderService, RenderServiceError } from '../src/render/renderService.js';

const SERVER_GRAPH = { '1': { class_type: 'SaveImage', inputs: { filename_prefix: 'server' } } };
const BROWSER_GRAPH = { '1': { class_type: 'EvilNode', inputs: { filename_prefix: 'browser' } } };

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'render-service-snapshot-'));
  const database = createDatabase(':memory:');
  const asset = new AssetsRepository(database).create({
    kind: 'reference',
    source: 'test',
    sha256: 'b'.repeat(64),
    mime: 'image/png',
    extension: 'png',
    byteSize: 1,
    storageKey: 'assets/reference.png',
    metadataStatus: 'confirmed',
  });
  let submitCount = 0;
  let submittedGraph: unknown;
  let releaseSubmission: (() => void) | undefined;
  let waitForRelease = false;
  const comfy = new ComfyClient({
    baseUrl: 'http://comfy.test',
    fetch: async (_input, init) => {
      submitCount += 1;
      submittedGraph = JSON.parse(String(init?.body));
      if (waitForRelease) await new Promise<void>((resolve) => { releaseSubmission = resolve; });
      return new Response(JSON.stringify({ prompt_id: `prompt-${submitCount}` }), { headers: { 'content-type': 'application/json' } });
    },
  });
  const service = new RenderService({ database, contentStore: new ContentAddressedStore(root), comfyClient: comfy });
  const recipe = service.createRecipe({ name: 'server-owned', version: 7, recipe: SERVER_GRAPH, inputs: [] });
  return {
    root,
    database,
    asset,
    recipe,
    service,
    get submitCount() { return submitCount; },
    get submittedGraph() { return submittedGraph; },
    set waitForRelease(value: boolean) { waitForRelease = value; },
    release() { releaseSubmission?.(); },
    async close() { database.close(); await rm(root, { recursive: true, force: true }); },
  };
}

test('creates a task from persisted business inputs and submits the server recipe graph', async () => {
  const f = await fixture();
  try {
    const created = await f.service.createTask({
      recipeId: f.recipe.id,
      recipeVersion: 7,
      assetId: f.asset.id,
      prompt: 'business prompt',
      seed: 17,
      idempotencyKey: 'server-owned-1',
    });
    assert.deepEqual((f.submittedGraph as { prompt: unknown }).prompt, SERVER_GRAPH);
    assert.equal(created.task.snapshot && (created.task.snapshot as any).recipeVersion, 7);
    assert.equal(f.submitCount, 1);
  } finally {
    await f.close();
  }
});

test('rejects browser workflow input and missing persisted source references', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      () => f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 7, assetId: f.asset.id, workflow: BROWSER_GRAPH, idempotencyKey: 'tampered' } as never),
      (error: unknown) => error instanceof RenderServiceError && error.code === 'UNTRUSTED_WORKFLOW' && error.status === 422,
    );
    await assert.rejects(
      () => f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 7, idempotencyKey: 'missing-source' }),
      (error: unknown) => error instanceof RenderServiceError && error.code === 'SOURCE_REFERENCE_REQUIRED' && error.status === 422,
    );
    assert.equal(f.submitCount, 0);
  } finally {
    await f.close();
  }
});

test('marks concurrent idempotent reuse and submits the same key once', async () => {
  const f = await fixture();
  f.waitForRelease = true;
  try {
    const first = f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 7, assetId: f.asset.id, seed: 1, idempotencyKey: 'concurrent-key' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 7, assetId: f.asset.id, seed: 1, idempotencyKey: 'concurrent-key' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.submitCount, 1);
    f.release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.reused, undefined);
    assert.equal(secondResult.reused, true);
    assert.equal(f.submitCount, 1);
  } finally {
    await f.close();
  }
});
