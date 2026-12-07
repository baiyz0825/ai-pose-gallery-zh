import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { AvatarGeneratorError, AvatarGeneratorService } from '../src/avatar/avatarGeneratorService.js';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ReferencesService } from '../src/references/referencesService.js';
import type { ComfyClient } from '../src/render/comfyClient.js';
import { ComfySerialQueue } from '../src/render/comfyQueue.js';
import { SettingsService } from '../src/settings/settingsService.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test('AvatarGenerator generates 2:3 full-body reference asset, stores user reference, and updates defaultPortraitRef + avatarAssetId', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'atelier-avatar-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const assets = new AssetsRepository(database);
  const settings = new SettingsService(database);
  const references = new ReferencesService(database);

  const faceStored = await contentStore.put(Buffer.concat([PNG, Buffer.from('face')]), 'face.png');
  const faceAsset = assets.create({
    kind: 'reference',
    source: 'avatar_face',
    sha256: faceStored.sha256,
    mime: faceStored.mime,
    extension: faceStored.extension,
    byteSize: faceStored.byteSize,
    width: 800,
    height: 1000,
    storageKey: faceStored.storageKey,
    metadataStatus: 'confirmed',
  });

  const unconfigured = new AvatarGeneratorService({
    database,
    contentStore,
    getComfyClient: () => undefined,
    comfyQueue: new ComfySerialQueue(),
  });
  assert.throws(
    () => unconfigured.startGenerate({ faceAssetId: faceAsset.id }),
    (err: unknown) => err instanceof AvatarGeneratorError && err.code === 'CONFIGURATION_REQUIRED',
  );

  let submittedPrompt = '';
  let latentSize: [number, number] | undefined;
  const fakeComfy = {
    uploadImage: async () => ({ name: 'uploaded_face.png', subfolder: '', type: 'input' }),
    submitPrompt: async (wf: Record<string, any>) => {
      submittedPrompt = String(wf['12']?.inputs?.prompt ?? '');
      latentSize = [wf['18']?.inputs?.width, wf['18']?.inputs?.height];
      return { promptId: 'avatar-job-1' };
    },
    getHistory: async () => ({
      status: { completed: true, status_str: 'success' },
      outputs: {
        '16': {
          images: [{ filename: 'avatar_out.png', subfolder: 'atelier', type: 'output' }],
        },
      },
    }),
    getView: async () => ({
      bytes: new Uint8Array(Buffer.concat([PNG, Buffer.from('avatar-out')])),
      mime: 'image/png',
    }),
  } as unknown as ComfyClient;

  const service = new AvatarGeneratorService({
    database,
    contentStore,
    getComfyClient: () => fakeComfy,
    comfyQueue: new ComfySerialQueue(),
    pollIntervalMs: 10,
    timeoutMs: 2000,
  });

  try {
    assert.throws(
      () => service.startGenerate({ facePortraitRef: 'builtin:../evil' }),
      (err: unknown) => err instanceof AvatarGeneratorError && err.code === 'VALIDATION_ERROR',
    );

    const job = service.startGenerate({
      faceAssetId: faceAsset.id,
      userProfile: {
        gender: '女',
        heightCm: 162,
        weightKg: 60,
        bodyType: '梨形',
        shoulderWidth: '窄肩',
      },
      setAsDefault: true,
    });

    let finalJob = job;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      finalJob = service.getJob(job.jobId);
      if (finalJob.status === 'done' || finalJob.status === 'failed') break;
    }

    assert.equal(finalJob.status, 'done');
    assert.deepEqual(latentSize, [832, 1248]);
    assert.ok(submittedPrompt.includes('162cm'));
    assert.ok(submittedPrompt.includes('60kg'));
    assert.ok(submittedPrompt.includes('梨形身材'));
    assert.ok(finalJob.assetId);
    assert.ok(finalJob.reference);

    const overview = references.list('portraits');
    assert.ok(overview.items.some((r) => r.assetId === finalJob.assetId));
    assert.equal(overview.defaults.portraitRef, `user:${finalJob.reference!.id}`);
    assert.equal(settings.getUserProfile().avatarAssetId, finalJob.assetId);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
