import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository, type AssetRecord } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { RenderTasksRepository } from '../src/db/repositories/renderTasksRepository.js';
import { RenderService } from '../src/render/renderService.js';
import { RenderSnapshotError, RenderSnapshotResolver } from '../src/render/renderSnapshot.js';
import { WardrobeRepository } from '../src/wardrobe/wardrobeRepository.js';
import type { ComfyClient } from '../src/render/comfyClient.js';

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const OUTPUT_PNG = Buffer.from(ONE_PIXEL_PNG);
OUTPUT_PNG[OUTPUT_PNG.length - 1] ^= 7;

function fakeComfy() {
  const uploads: Array<{ bytes: Uint8Array; filename: string }> = [];
  const prompts: Array<Record<string, unknown>> = [];
  let historyCalls = 0;
  const client = {
    async uploadImage(bytes: Uint8Array, filename: string) {
      uploads.push({ bytes, filename });
      return { name: filename, subfolder: '', type: 'input' };
    },
    async submitPrompt(workflow: Record<string, unknown>) {
      prompts.push(workflow);
      return { promptId: 'business-prompt-1' };
    },
    async getHistory() {
      historyCalls += 1;
      return historyCalls === 1
        ? { status: { status_str: 'success', completed: true }, outputs: { '99': { images: [{ filename: 'result.png', subfolder: '', type: 'output' }] } } }
        : undefined;
    },
    async getQueue() { return { queue_running: [], queue_pending: [] }; },
    async getView() { return { bytes: OUTPUT_PNG, mimeType: 'image/png', file: { filename: 'result.png', subfolder: '', type: 'output' } }; },
  } as unknown as ComfyClient;
  return { client, uploads, prompts };
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'business-render-'));
  const database = createDatabase(':memory:');
  const store = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  let imageIndex = 0;
  const createAsset = async (name: string, kind: AssetRecord['kind'] = 'reference') => {
    const bytes = Buffer.from(ONE_PIXEL_PNG);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] + imageIndex++) % 255;
    const stored = await store.put(bytes, `${name}.png`);
    return assets.create({ kind, source: 'test', sha256: stored.sha256, mime: stored.mime, extension: stored.extension, byteSize: stored.byteSize, width: stored.width, height: stored.height, storageKey: stored.storageKey, metadataStatus: 'parsed' });
  };
  const portrait = await createAsset('portrait');
  const wardrobeAsset = await createAsset('wardrobe', 'wardrobe');
  const pose = await createAsset('pose');
  const wardrobe = new WardrobeRepository(database).createItemWithVersion('blue-coat', wardrobeAsset.id, { status: 'confirmed', assetId: wardrobeAsset.id });
  const recipe = new RenderTasksRepository(database).createRecipe({
    id: 'business-recipe',
    name: 'qwen-2509',
    version: 1,
    recipe: {
      '10': { class_type: 'LoadImage', inputs: { image: 'portrait-original.png' } },
      '20': { class_type: 'LoadImage', inputs: { image: 'wardrobe-original.png' } },
      '30': { class_type: 'LoadImage', inputs: { image: 'pose-original.png' } },
      '40': { class_type: 'SaveImage', inputs: { images: ['10', '20', '30'], filename_prefix: 'business' } },
    },
    snapshot: { source: 'persisted' },
  });
  const comfy = fakeComfy();
  const service = new RenderService({ database, contentStore: store, comfyClient: comfy.client });
  return { database, store, service, resolver: new RenderSnapshotResolver(database), recipe, portrait, wardrobeAsset, wardrobe, pose, comfy, close: async () => { database.close(); await rm(root, { recursive: true, force: true }); } };
}

test('business resolver requires portrait, wardrobe or outfit, and pose references', async () => {
  const f = await fixture();
  try {
    assert.throws(() => f.resolver.resolveBusiness({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id }), (error: unknown) => error instanceof RenderSnapshotError && error.code === 'POSE_REFERENCE_REQUIRED');
    assert.throws(() => f.resolver.resolveBusiness({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, poseAssetId: f.pose.id }), (error: unknown) => error instanceof RenderSnapshotError && error.code === 'WARDROBE_REFERENCE_REQUIRED');
    const snapshot = f.resolver.resolveBusiness({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id });
    assert.equal(snapshot.portrait.record.id, f.portrait.id);
    assert.equal(snapshot.wardrobeAsset.record.id, f.wardrobeAsset.id);
    assert.equal(snapshot.pose.record.id, f.pose.id);
  } finally { await f.close(); }
});

test('business task uploads portrait, wardrobe, pose in order, rewrites only persisted LoadImage nodes, and persists result', async () => {
  const f = await fixture();
  try {
    const created = await f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id, prompt: 'keep this prompt', seed: 7 }, 'business-key');
    assert.equal(f.comfy.uploads.length, 3);
    assert.deepEqual(f.comfy.uploads.map((upload) => upload.filename.replace(/\.[^.]+$/, '').split('-').at(-1)), ['0', '1', '2']);
    assert.equal(f.comfy.prompts.length, 1);
    const graph = f.comfy.prompts[0] as Record<string, { inputs?: Record<string, unknown> }>;
    assert.equal(graph['10']?.inputs?.image, f.comfy.uploads[0]?.filename);
    assert.equal(graph['20']?.inputs?.image, f.comfy.uploads[1]?.filename);
    assert.equal(graph['30']?.inputs?.image, f.comfy.uploads[2]?.filename);
    assert.equal(graph['40']?.inputs?.filename_prefix, 'business');
    const reconciled = await f.service.reconcileTask(created.task.id);
    assert.equal(reconciled.task.status, 'succeeded', reconciled.error ?? JSON.stringify(reconciled));
    assert.equal(reconciled.results.length, 1);
    const result = reconciled.results[0];
    assert(result);
    const provenance = (result.snapshot as { provenance?: { inputRefs?: { portraitAssetId?: string; poseAssetId?: string } } }).provenance;
    assert.equal(provenance?.inputRefs?.portraitAssetId, f.portrait.id);
    assert.equal(provenance?.inputRefs?.poseAssetId, f.pose.id);
    assert.equal(f.service.listAssets().filter((asset) => asset.kind === 'generated').length, 1);
  } finally { await f.close(); }
});

test('business depth rendering rejects a graph without a dedicated depth LoadImage', async () => {
  const f = await fixture();
  try {
    const recipe = f.service.createRecipe({
      name: 'qwen-2509-no-depth',
      version: 1,
      recipe: {
        '10': { class_type: 'LoadImage', inputs: { image: 'portrait.png' } },
        '20': { class_type: 'LoadImage', inputs: { image: 'wardrobe.png' } },
        '30': { class_type: 'LoadImage', inputs: { image: 'pose.png' } },
      },
      inputs: [],
    });
    await assert.rejects(
      () => f.service.createTask({ recipeId: recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id, poseVariant: 'depth' }, 'incompatible-depth-key'),
      /POSE_VARIANT_INCOMPATIBLE|dedicated pose_depth/,
    );
    assert.equal(f.comfy.uploads.length, 0);
  } finally { await f.close(); }
});

test('browser workflow injection is rejected and idempotent retry does not upload or submit again', async () => {
  const f = await fixture();
  try {
    await assert.rejects(() => f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id, workflow: { evil: true } }, 'browser-key'), /UNTRUSTED_WORKFLOW|workflow/i);
    await f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id }, 'retry-key');
    await f.service.createTask({ recipeId: f.recipe.id, recipeVersion: 1, assetId: f.portrait.id, wardrobeItemVersionId: f.wardrobe.version.id, poseAssetId: f.pose.id }, 'retry-key');
    assert.equal(f.comfy.uploads.length, 3);
    assert.equal(f.comfy.prompts.length, 1);
  } finally { await f.close(); }
});
