import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import type { CatalogRepository } from '../catalog/catalogStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { ReferencesService, type UserReferenceView } from '../references/referencesService.js';
import type { ComfyClient, ComfyHistoryEntry } from '../render/comfyClient.js';
import type { ComfySerialQueue } from '../render/comfyQueue.js';
import { SettingsService } from '../settings/settingsService.js';
import {
  buildAvatarGeneratePrompt,
  describeUserBodyProfile,
  type UserProfile,
} from '../wardrobe/garmentMeta.js';

const AVATAR_TIMEOUT_MS = 240_000;
const BUILTIN_PORTRAIT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

const FALLBACK_AVATAR_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'face_ref.png' } },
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
  '16': { class_type: 'SaveImage', inputs: { images: ['15', 0], filename_prefix: 'atelier/avatar_gen' } },
  '18': { class_type: 'EmptySD3LatentImage', inputs: { width: 832, height: 1248, batch_size: 1 } },
  '24': { class_type: 'ReferenceLatent', inputs: { conditioning: ['12', 0], latent: ['11', 0] } },
  '26': { class_type: 'ReferenceLatent', inputs: { conditioning: ['13', 0], latent: ['11', 0] } },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadAvatarWorkflow(): Record<string, unknown> {
  const filename = 'atelier_avatar_generate.api.json';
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
      // ignore and fall back
    }
  }
  return structuredClone(FALLBACK_AVATAR_WORKFLOW);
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

export class AvatarGeneratorError extends Error {
  public constructor(
    public readonly code: 'ASSET_NOT_FOUND' | 'CONFIGURATION_REQUIRED' | 'JOB_NOT_FOUND' | 'VALIDATION_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'AvatarGeneratorError';
  }
}

export type AvatarGenerateJobView = {
  jobId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  assetId?: string | null;
  imageUrl?: string | null;
  reference?: UserReferenceView;
  error?: string | null;
};

export type AvatarGeneratorOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  catalog?: CatalogRepository;
  getComfyClient: () => ComfyClient | undefined;
  comfyQueue: ComfySerialQueue;
  pollIntervalMs?: number;
  timeoutMs?: number;
  contentBase?: string;
};

export class AvatarGeneratorService {
  private readonly assets: AssetsRepository;
  private readonly settings: SettingsService;
  private readonly references: ReferencesService;
  private readonly jobs = new Map<string, AvatarGenerateJobView>();
  private readonly pollIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly contentBase: string;

  public constructor(private readonly options: AvatarGeneratorOptions) {
    this.contentBase = options.contentBase ?? '/api/assets';
    this.assets = new AssetsRepository(options.database);
    this.settings = new SettingsService(options.database);
    this.references = new ReferencesService(options.database, this.contentBase);
    this.pollIntervalMs = options.pollIntervalMs ?? 1_500;
    this.timeoutMs = options.timeoutMs ?? AVATAR_TIMEOUT_MS;
  }

  public startGenerate(input: unknown = {}): AvatarGenerateJobView {
    const comfyClient = this.options.getComfyClient();
    if (!comfyClient) {
      throw new AvatarGeneratorError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
    }

    if (!isRecord(input)) {
      throw new AvatarGeneratorError('VALIDATION_ERROR', 'request body must be an object');
    }

    const faceAssetId = typeof input.faceAssetId === 'string' ? input.faceAssetId.trim() : '';
    const facePortraitRef = typeof input.facePortraitRef === 'string' ? input.facePortraitRef.trim() : '';
    const setAsDefault = typeof input.setAsDefault === 'boolean' ? input.setAsDefault : true;

    if (!faceAssetId && !facePortraitRef) {
      throw new AvatarGeneratorError('VALIDATION_ERROR', 'faceAssetId or facePortraitRef is required');
    }

    if (facePortraitRef && facePortraitRef.startsWith('builtin:')) {
      const id = facePortraitRef.slice('builtin:'.length).trim();
      if (!BUILTIN_PORTRAIT_ID_RE.test(id)) {
        throw new AvatarGeneratorError('VALIDATION_ERROR', 'Invalid builtin portrait ref');
      }
    }

    // Validate asset existence synchronously before queuing
    if (faceAssetId && !this.assets.findById(faceAssetId)) {
      throw new AvatarGeneratorError('ASSET_NOT_FOUND', 'Face reference asset was not found');
    }

    const mergedProfile: UserProfile = {
      ...this.settings.getUserProfile(),
      ...(isRecord(input.userProfile) ? (input.userProfile as UserProfile) : {}),
    };

    const jobId = randomUUID();
    const job: AvatarGenerateJobView = {
      jobId,
      status: 'queued',
      assetId: null,
      imageUrl: null,
      error: null,
    };
    this.jobs.set(jobId, job);

    void this.runJob(jobId, { faceAssetId, facePortraitRef, userProfile: mergedProfile, setAsDefault });
    return { ...job };
  }

  public getJob(jobId: string): AvatarGenerateJobView {
    const clean = jobId.trim();
    if (!clean) throw new AvatarGeneratorError('VALIDATION_ERROR', 'jobId is required');
    const job = this.jobs.get(clean);
    if (!job) throw new AvatarGeneratorError('JOB_NOT_FOUND', 'Avatar generation job was not found');
    return { ...job };
  }

  private async resolveFaceBytes(faceAssetId: string, facePortraitRef: string): Promise<{ bytes: Uint8Array; ext: string }> {
    if (faceAssetId) {
      const asset = this.assets.findById(faceAssetId);
      if (!asset) {
        throw new AvatarGeneratorError('ASSET_NOT_FOUND', 'Face reference asset was not found');
      }
      const bytes = await readFile(await this.options.contentStore.resolve(asset.storageKey));
      return { bytes, ext: asset.extension || 'png' };
    }

    if (facePortraitRef.startsWith('user:')) {
      const refId = facePortraitRef.slice('user:'.length).trim();
      const found = this.references.list('portraits').items.find((r) => r.id === refId);
      if (!found) throw new AvatarGeneratorError('ASSET_NOT_FOUND', 'User portrait reference was not found');
      const asset = this.assets.findById(found.assetId);
      if (!asset) throw new AvatarGeneratorError('ASSET_NOT_FOUND', 'Face reference asset was not found');
      const bytes = await readFile(await this.options.contentStore.resolve(asset.storageKey));
      return { bytes, ext: asset.extension || 'png' };
    }

    const builtinId = facePortraitRef.startsWith('builtin:')
      ? facePortraitRef.slice('builtin:'.length).trim()
      : facePortraitRef.trim();

    if (!BUILTIN_PORTRAIT_ID_RE.test(builtinId)) {
      throw new AvatarGeneratorError('VALIDATION_ERROR', 'Invalid portrait reference id');
    }

    const relPath = `img/portrait/${builtinId}.webp`;
    if (this.options.catalog) {
      try {
        const bytes = await this.options.catalog.read(relPath);
        return { bytes, ext: 'webp' };
      } catch {
        // fall through to filesystem candidates
      }
    }

    const candidates = [
      process.env.BUSINESS_CATALOG_ROOT ? path.resolve(process.env.BUSINESS_CATALOG_ROOT, relPath) : '',
      path.resolve('/app/catalog', relPath),
      path.resolve(process.cwd(), relPath),
      path.resolve(process.cwd(), 'catalog', relPath),
      path.resolve(process.cwd(), '..', relPath),
    ].filter(Boolean);

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return { bytes: await readFile(candidate), ext: 'webp' };
        }
      } catch {
        // ignore and continue
      }
    }

    throw new AvatarGeneratorError('ASSET_NOT_FOUND', `Builtin portrait ${builtinId} could not be read`);
  }

  private async runJob(
    jobId: string,
    opts: { faceAssetId: string; facePortraitRef: string; userProfile: UserProfile; setAsDefault: boolean },
  ): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.status = 'processing';

    try {
      const comfyClient = this.options.getComfyClient();
      if (!comfyClient) {
        throw new AvatarGeneratorError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
      }

      const { bytes, ext } = await this.resolveFaceBytes(opts.faceAssetId, opts.facePortraitRef);
      const prompt = buildAvatarGeneratePrompt(opts.userProfile);
      const seed = Math.floor(100_000 + Math.random() * 899_999);
      const deadline = Date.now() + this.timeoutMs;
      const remaining = () => Math.max(200, deadline - Date.now());

      const createdAssetId = await this.options.comfyQueue.runExclusive(async () => {
        if (Date.now() >= deadline) {
          throw new Error('Avatar generation timed out before dispatch');
        }
        const filename = `avatar_face_${randomUUID().slice(0, 8)}.${ext}`;
        const uploaded = await comfyClient.uploadImage(bytes, filename, { timeoutMs: remaining() });

        const workflow = loadAvatarWorkflow();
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
          `atelier-avatar-${randomUUID().slice(0, 8)}`,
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
          throw new Error('ComfyUI avatar generation failed or timed out');
        }

        const outMeta = extractNode16Image(entry);
        if (!outMeta) {
          throw new Error('ComfyUI avatar generation did not produce Node 16 output');
        }

        const view = await comfyClient.getView(outMeta.filename, outMeta.subfolder, outMeta.type, {
          timeoutMs: remaining(),
        });
        const stored = await this.options.contentStore.put(view.bytes, outMeta.filename);
        const assetRecord =
          this.assets.findBySha256(stored.sha256) ??
          this.assets.create({
            kind: 'reference',
            source: 'avatar_generated',
            sha256: stored.sha256,
            mime: stored.mime,
            extension: stored.extension,
            byteSize: stored.byteSize,
            width: stored.width,
            height: stored.height,
            storageKey: stored.storageKey,
            metadataStatus: 'confirmed',
          });
        return assetRecord.id;
      });

      const subtitle = describeUserBodyProfile(opts.userProfile) || '个人身材专属全身素体底图';
      const refView = this.references.create({
        kind: 'portraits',
        title: `专属身材底图 · ${opts.userProfile.heightCm ?? 165}cm`,
        subtitle: subtitle.slice(0, 180),
        assetId: createdAssetId,
        setAsDefault: opts.setAsDefault,
      });

      this.settings.update({
        userProfile: {
          ...opts.userProfile,
          avatarAssetId: createdAssetId,
        },
      });

      job.status = 'done';
      job.assetId = createdAssetId;
      job.imageUrl = `${this.contentBase}/${encodeURIComponent(createdAssetId)}/content`;
      job.reference = refView;
    } catch (error) {
      job.status = 'failed';
      job.error = error instanceof Error ? error.message : 'Avatar generation failed';
    }
  }
}
