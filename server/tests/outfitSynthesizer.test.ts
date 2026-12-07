import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { OutfitService } from '../src/outfit/outfitService.js';
import { OutfitSynthesizerError, OutfitSynthesizerService } from '../src/outfit/outfitSynthesizer.js';
import type { ComfyClient } from '../src/render/comfyClient.js';
import { ComfySerialQueue } from '../src/render/comfyQueue.js';
import { WardrobeService } from '../src/wardrobe/wardrobeService.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('OutfitSynthesizer preserves collageAssetId, upgrades canonicalAssetId & synthesizedAssetId via ComfySerialQueue', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-synth-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);

  const putAsset = async (kind: 'wardrobe' | 'generated', name: string, salt: string) => {
    const stored = await contentStore.put(Buffer.concat([PNG, Buffer.from(salt)]), name);
    return assets.create({
      kind,
      source: 'test',
      sha256: stored.sha256,
      mime: stored.mime,
      extension: stored.extension,
      byteSize: stored.byteSize,
      width: 896,
      height: 1120,
      storageKey: stored.storageKey,
      metadataStatus: 'confirmed',
    });
  };

  const shirtAsset = await putAsset('wardrobe', 'shirt.png', 'shirt');
  const pantsAsset = await putAsset('wardrobe', 'pants.png', 'pants');
  const collageAsset = await putAsset('generated', 'collage.png', 'collage');

  const wardrobe = new WardrobeService(database);
  const shirt = wardrobe.create({
    name: '米白棉麻衬衫',
    category: '上衣',
    season: '春秋',
    material: '棉麻',
    assetId: shirtAsset.id,
  });
  const pants = wardrobe.create({
    name: '深棕直筒西裤',
    category: '下装',
    season: '春秋',
    material: '羊毛',
    assetId: pantsAsset.id,
  });

  const outfits = new OutfitService(database);
  const outfit = outfits.create({
    name: '松弛通勤双件套',
    scene: '日常通勤',
    canonicalAssetId: collageAsset.id,
    members: [
      { slot: '上衣', wardrobeItemVersionId: shirt.currentVersion.id },
      { slot: '下装', wardrobeItemVersionId: pants.currentVersion.id },
    ],
  });
  assert.equal(outfit.collageAssetId, collageAsset.id);
  assert.equal(outfit.synthesizedAssetId, null);
  assert.ok(outfit.aggregatedMeta.outfitPrompt.includes('米白棉麻衬衫'));

  // Without ComfyUI client configured -> CONFIGURATION_REQUIRED
  const unconfigured = new OutfitSynthesizerService({
    database,
    contentStore,
    getComfyClient: () => undefined,
    comfyQueue: new ComfySerialQueue(),
  });
  assert.throws(
    () => unconfigured.startOutfitSynthesize(outfit.id),
    (err: unknown) => err instanceof OutfitSynthesizerError && err.code === 'CONFIGURATION_REQUIRED',
  );

  let submittedPrompt = '';
  const fakeComfy = {
    uploadImage: async () => ({ name: 'uploaded_collage.png', subfolder: '', type: 'input' }),
    submitPrompt: async (workflow: Record<string, any>) => {
      submittedPrompt = String(workflow['12']?.inputs?.prompt ?? '');
      return { promptId: 'prompt-synth-1' };
    },
    getHistory: async () => ({
      status: { completed: true, status_str: 'success' },
      outputs: {
        '16': {
          images: [{ filename: 'synth_result.png', subfolder: 'atelier', type: 'output' }],
        },
      },
    }),
    getView: async () => ({
      bytes: new Uint8Array(Buffer.concat([PNG, Buffer.from('synth')])),
      mime: 'image/png',
    }),
  } as unknown as ComfyClient;

  const synthService = new OutfitSynthesizerService({
    database,
    contentStore,
    getComfyClient: () => fakeComfy,
    comfyQueue: new ComfySerialQueue(),
    pollIntervalMs: 10,
    timeoutMs: 2000,
  });

  try {
    const job = synthService.startOutfitSynthesize(outfit.id);
    assert.ok(job.jobId);

    let finalJob = job;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      finalJob = synthService.getJob(job.jobId);
      if (finalJob.status === 'done' || finalJob.status === 'failed') break;
    }

    assert.equal(finalJob.status, 'done');
    assert.ok(submittedPrompt.includes('无头隐形人台立体穿搭成品图'));
    assert.ok(submittedPrompt.includes('米白棉麻衬衫'));
    assert.ok(finalJob.synthesizedAssetId);
    assert.equal(finalJob.collageAssetId, collageAsset.id);

    const updated = outfits.list().find((o) => o.id === outfit.id);
    assert.ok(updated);
    assert.equal(updated.collageAssetId, collageAsset.id);
    assert.equal(updated.synthesizedAssetId, finalJob.synthesizedAssetId);
    assert.equal(updated.canonicalAssetId, finalJob.synthesizedAssetId);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
