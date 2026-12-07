import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository, type AssetRecord } from '../db/repositories/assetsRepository.js';
import type { ComfyClient, ComfyHistoryEntry } from '../render/comfyClient.js';
import type { ComfySerialQueue } from '../render/comfyQueue.js';
import { buildOutfitSynthesizePrompt, type MetaGarmentInput } from '../wardrobe/garmentMeta.js';
import { WardrobeRepository } from '../wardrobe/wardrobeRepository.js';
import { OutfitRepository } from './outfitRepository.js';
import { OutfitService, type OutfitView } from './outfitService.js';

const SYNTHESIZE_TIMEOUT_MS = 240_000;

const FALLBACK_SYNTHESIZE_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'outfit_collage.png' } },
  '4': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'Qwen-Image-Edit-2509-Q4_K_M.gguf' } },
  '5': {
    class_type: 'LoraLoaderModelOnly',
    inputs: {
      model: ['4', 0],
      lora_name: 'Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors',
      strength_model: 1.0,
    },
  },
  '6': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['5', 0], shift: 3.0 } },
  '7': { class_type: 'CFGNorm', inputs: { model: ['6', 0], strength: 1.0 } },
  '8': { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: 'Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf', type: 'qwen_image' } },
  '9': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
  '10': {
    class_type: 'ImageScaleToTotalPixels',
    inputs: { image: ['1', 0], upscale_method: 'lanczos', megapixels: 0.95, resolution_steps: 16 },
  },
  '11': { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['9', 0] } },
  '12': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], prompt: '' } },
  '13': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], prompt: '' } },
  '14': {
    class_type: 'KSampler',
    inputs: {
      model: ['7', 0],
      positive: ['24', 0],
      negative: ['26', 0],
      latent_image: ['18', 0],
      seed: 20261208,
      steps: 4,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1.0,
    },
  },
  '15': { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['9', 0] } },
  '16': { class_type: 'SaveImage', inputs: { images: ['15', 0], filename_prefix: 'atelier/outfit_synth' } },
  '18': { class_type: 'EmptySD3LatentImage', inputs: { width: 832, height: 1248, batch_size: 1 } },
  '24': { class_type: 'ReferenceLatent', inputs: { conditioning: ['12', 0], latent: ['11', 0] } },
  '26': { class_type: 'ReferenceLatent', inputs: { conditioning: ['13', 0], latent: ['11', 0] } },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadSynthesizeWorkflow(): Record<string, unknown> {
  const filename = 'atelier_outfit_synthesize.api.json';
  const candidates = [
    new URL(`../../../src/workflows/${filename}`, import.meta.url),
    path.resolve(process.cwd(), `src/workflows/${filename}`),
    path.resolve(process.cwd(), `../src/workflows/${filename}`),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (isRecord(parsed)) return parsed;
      }
    } catch {
      // ignore and try next
    }
  }
  return structuredClone(FALLBACK_SYNTHESIZE_WORKFLOW);
}

function extractNode16Image(entry: ComfyHistoryEntry): { filename: string; subfolder: string; type: string } | undefined {
  const outputs = entry.outputs;
  if (!isRecord(outputs)) return undefined;
  const nodeOut = outputs['16'];
  if (!isRecord(nodeOut) || !Array.isArray(nodeOut.images)) return undefined;
  for (const img of nodeOut.images) {
    if (isRecord(img) && typeof img.filename === 'string' && img.filename.trim() !== '') {
      return {
        filename: img.filename,
        subfolder: typeof img.subfolder === 'string' ? img.subfolder : '',
        type: typeof img.type === 'string' ? img.type : 'output',
      };
    }
  }
  return undefined;
}

export class OutfitSynthesizerError extends Error {
  public constructor(
    public readonly code: 'OUTFIT_NOT_FOUND' | 'ASSET_NOT_FOUND' | 'CONFIGURATION_REQUIRED' | 'JOB_NOT_FOUND' | 'VALIDATION_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'OutfitSynthesizerError';
  }
}

export type OutfitSynthesizeJobView = {
  jobId: string;
  outfitId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  synthesizedAssetId?: string | null;
  synthesizedImageUrl?: string | null;
  collageAssetId?: string | null;
  collageImageUrl?: string | null;
  error?: string | null;
  outfit?: OutfitView;
};

export type OutfitSynthesizerOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  getComfyClient: () => ComfyClient | undefined;
  comfyQueue: ComfySerialQueue;
  pollIntervalMs?: number;
  timeoutMs?: number;
  contentBase?: string;
};

export class OutfitSynthesizerService {
  private readonly outfits: OutfitService;
  private readonly outfitRepo: OutfitRepository;
  private readonly wardrobe: WardrobeRepository;
  private readonly assets: AssetsRepository;
  private readonly jobs = new Map<string, OutfitSynthesizeJobView>();
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly contentBase: string;

  public constructor(private readonly options: OutfitSynthesizerOptions) {
    this.contentBase = options.contentBase ?? '/api/assets';
    this.outfits = new OutfitService(options.database, this.contentBase);
    this.outfitRepo = new OutfitRepository(options.database);
    this.wardrobe = new WardrobeRepository(options.database);
    this.assets = new AssetsRepository(options.database);
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.timeoutMs = options.timeoutMs ?? SYNTHESIZE_TIMEOUT_MS;
  }

  public startOutfitSynthesize(outfitId: string): OutfitSynthesizeJobView {
    const cleanId = outfitId.trim();
    if (!cleanId) {
      throw new OutfitSynthesizerError('VALIDATION_ERROR', 'outfitId must be a non-empty string');
    }
    const comfyClient = this.options.getComfyClient();
    if (!comfyClient) {
      throw new OutfitSynthesizerError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
    }

    const outfit = this.outfits.find(cleanId);
    if (!outfit) {
      throw new OutfitSynthesizerError('OUTFIT_NOT_FOUND', 'Outfit was not found');
    }

    const sourceAssetId = outfit.collageAssetId ?? outfit.canonicalAssetId;
    if (!sourceAssetId) {
      throw new OutfitSynthesizerError('ASSET_NOT_FOUND', 'Outfit has no collage source image to synthesize');
    }
    const sourceAsset = this.assets.findById(sourceAssetId);
    if (!sourceAsset) {
      throw new OutfitSynthesizerError('ASSET_NOT_FOUND', 'Referenced outfit collage asset was not found');
    }

    const jobId = randomUUID();
    const job: OutfitSynthesizeJobView = {
      jobId,
      outfitId: outfit.id,
      status: 'queued',
      synthesizedAssetId: outfit.synthesizedAssetId,
      synthesizedImageUrl: outfit.synthesizedImageUrl,
      collageAssetId: sourceAsset.id,
      collageImageUrl: `${this.contentBase}/${encodeURIComponent(sourceAsset.id)}/content`,
    };
    this.jobs.set(jobId, job);

    void this.runJob(jobId, outfit, sourceAsset);
    return { ...job };
  }

  public getJob(jobId: string): OutfitSynthesizeJobView {
    const cleanId = jobId.trim();
    if (!cleanId) {
      throw new OutfitSynthesizerError('VALIDATION_ERROR', 'jobId must be a non-empty string');
    }
    const job = this.jobs.get(cleanId);
    if (!job) {
      throw new OutfitSynthesizerError('JOB_NOT_FOUND', 'Outfit synthesize job was not found');
    }
    return { ...job };
  }

  private buildMemberInputs(outfit: OutfitView): MetaGarmentInput[] {
    return outfit.currentVersion.members.map((m) => {
      const snap = isRecord(m.snapshot) ? m.snapshot : undefined;
      const item = m.wardrobeItemId ? this.wardrobe.findItemById(m.wardrobeItemId) : undefined;
      return {
        id: m.wardrobeItemId,
        name: typeof snap?.name === 'string' ? snap.name : m.slot,
        category: typeof snap?.category === 'string' ? snap.category : m.slot,
        season: item?.season ?? '四季',
        colorHex: item?.colorHex ?? '',
        colorName: item?.colorName ?? '',
        material: item?.material ?? '',
        tags: Array.isArray(snap?.tags)
          ? snap.tags.filter((t): t is string => typeof t === 'string')
          : [],
        attributes: snap?.attributes,
      };
    });
  }

  private async runJob(jobId: string, outfit: OutfitView, sourceAsset: AssetRecord): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.status = 'processing';

    try {
      const comfyClient = this.options.getComfyClient();
      if (!comfyClient) {
        throw new OutfitSynthesizerError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
      }

      const filePath = await this.options.contentStore.resolve(sourceAsset.storageKey);
      const sourceBytes = await readFile(filePath);
      const memberInputs = this.buildMemberInputs(outfit);
      const prompt = buildOutfitSynthesizePrompt(memberInputs, { scene: outfit.scene });
      const seed = Math.floor(100_000 + Math.random() * 899_999);

      const deadline = Date.now() + this.timeoutMs;
      const remaining = () => Math.max(200, deadline - Date.now());

      const synthAssetId = await this.options.comfyQueue.runExclusive(async () => {
        if (Date.now() >= deadline) {
          throw new Error('Outfit synthesize job timed out before dispatch');
        }
        const inputFilename = `outfit_syn_${outfit.id.slice(0, 12)}_${randomUUID().slice(0, 6)}.${sourceAsset.extension}`;
        const uploaded = await comfyClient.uploadImage(sourceBytes, inputFilename, {
          timeoutMs: remaining(),
        });

        const workflow = loadSynthesizeWorkflow();
        if (isRecord(workflow['1']) && isRecord(workflow['1'].inputs)) {
          workflow['1'].inputs.image = uploaded.name;
        }
        if (isRecord(workflow['12']) && isRecord(workflow['12'].inputs)) {
          workflow['12'].inputs.prompt = prompt;
        }
        if (isRecord(workflow['14']) && isRecord(workflow['14'].inputs)) {
          workflow['14'].inputs.seed = seed;
        }

        const submitted = await comfyClient.submitPrompt(
          workflow,
          `atelier-synth-${randomUUID().slice(0, 8)}`,
          { timeoutMs: remaining() },
        );

        let entry: ComfyHistoryEntry | undefined;
        while (Date.now() < deadline) {
          const h = await comfyClient.getHistory(submitted.promptId, { timeoutMs: remaining() });
          if (h) {
            const st = h.status?.status_str;
            if (h.status?.completed === true || st === 'success' || st === 'error') {
              entry = h;
              break;
            }
          }
          const waitMs = Math.min(this.pollIntervalMs, Math.max(0, deadline - Date.now()));
          if (waitMs <= 0) break;
          await new Promise((r) => setTimeout(r, waitMs));
        }

        if (!entry || entry.status?.status_str === 'error') {
          throw new Error('ComfyUI outfit synthesis failed or timed out');
        }

        const outMeta = extractNode16Image(entry);
        if (!outMeta) {
          throw new Error('ComfyUI outfit synthesis did not produce Node 16 output');
        }

        const view = await comfyClient.getView(outMeta.filename, outMeta.subfolder, outMeta.type, {
          timeoutMs: remaining(),
        });
        const stored = await this.options.contentStore.put(view.bytes, outMeta.filename);
        const createdAsset =
          this.assets.findBySha256(stored.sha256) ??
          this.assets.create({
            kind: 'wardrobe',
            source: 'outfit_synthesized',
            sha256: stored.sha256,
            mime: stored.mime,
            extension: stored.extension,
            byteSize: stored.byteSize,
            width: stored.width,
            height: stored.height,
            storageKey: stored.storageKey,
            metadataStatus: 'confirmed',
          });
        return createdAsset.id;
      });

      // Persist synthesizedAssetId & preserve collageAssetId in current outfit version
      const currentVersion = this.outfitRepo.findCurrentVersion(outfit.id);
      if (currentVersion) {
        const prevSnap = isRecord(currentVersion.snapshot) ? currentVersion.snapshot : {};
        const nextSnap = {
          ...prevSnap,
          collageAssetId: sourceAsset.id,
          synthesizedAssetId: synthAssetId,
          synthesizedSeed: seed,
          synthesizedAt: utcNow(),
        };
        this.options.database.transaction(() => {
          this.options.database
            .prepare('UPDATE outfit_versions SET canonical_asset_id = ?, snapshot_json = ? WHERE id = ?')
            .run(synthAssetId, JSON.stringify(nextSnap), currentVersion.id);
          this.options.database
            .prepare('UPDATE outfits SET updated_at = ? WHERE id = ?')
            .run(utcNow(), outfit.id);
        })();
      }

      const refreshed = this.outfits.find(outfit.id);
      job.status = 'done';
      job.synthesizedAssetId = synthAssetId;
      job.synthesizedImageUrl = `${this.contentBase}/${encodeURIComponent(synthAssetId)}/content`;
      job.outfit = refreshed;
    } catch (error) {
      job.status = 'failed';
      job.error = error instanceof Error ? error.message : 'Outfit synthesis failed';
    }
  }
}
