import { createHash, randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository, type AssetRecord } from '../db/repositories/assetsRepository.js';
import {
  RenderTasksRepository,
  type ComfyJobRecord,
  type RenderQuality,
  type RenderRecipeRecord,
  type ResultRecord,
  type TaskRecord,
} from '../db/repositories/renderTasksRepository.js';
import { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import { RenderSnapshotError, RenderSnapshotResolver, type BusinessRenderSnapshot, type RenderSnapshot, type RenderSnapshotRequest } from './renderSnapshot.js';
import {
  ComfyClient,
  ComfyClientError,
  ComfySubmissionRejectedError,
  ComfySubmissionUnknownError,
  type ComfyHistoryEntry,
} from './comfyClient.js';
import { ComfySerialQueue } from './comfyQueue.js';

export const BUILTIN_TRYON_RECIPE_ID = 'builtin-qwen-2509-tryon-gguf';
export const DEFAULT_TRYON_PROMPT =
  '保持图1人物面部特征与身份，将图2中的整套服装自然真实地穿在图1人物身上，严格保持图3的身体动作与构图，自然棚拍柔光，还原织物垂感与细节。';

const QUALITY_PRESETS: Record<RenderQuality, { megapixels: number; steps: number; credits: number }> = {
  fast: { megapixels: 0.7, steps: 4, credits: 1 },
  standard: { megapixels: 1.0, steps: 4, credits: 2 },
  hd: { megapixels: 1.35, steps: 8, credits: 4 },
};

const DEFAULT_WEEKLY_BUDGET = 30;

const FALLBACK_QWEN_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'portrait_ref.png' }, _meta: { title: '图1：人像参考 (Portrait)' } },
  '2': { class_type: 'LoadImage', inputs: { image: 'costume_ref.png' }, _meta: { title: '图2：服装参考 (Costume)' } },
  '3': { class_type: 'LoadImage', inputs: { image: 'pose_ref.png' }, _meta: { title: '图3：姿势参考 (Pose)' } },
  '4': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'Qwen-Image-Edit-2509-Q4_K_M.gguf' } },
  '5': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['4', 0], lora_name: 'Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors', strength_model: 1.0 } },
  '6': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['5', 0], shift: 3.0 } },
  '7': { class_type: 'CFGNorm', inputs: { model: ['6', 0], strength: 1.0 } },
  '8': { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: 'Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf', type: 'qwen_image' } },
  '9': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
  '10': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['3', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 16 } },
  '11': { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['9', 0] } },
  '12': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], image2: ['2', 0], image3: ['3', 0], prompt: '' } },
  '13': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], image2: ['2', 0], image3: ['3', 0], prompt: '' } },
  '14': { class_type: 'KSampler', inputs: { model: ['7', 0], positive: ['25', 0], negative: ['27', 0], latent_image: ['11', 0], seed: 20261031, steps: 4, cfg: 1.0, sampler_name: 'euler', scheduler: 'simple', denoise: 1.0 } },
  '15': { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['9', 0] } },
  '16': { class_type: 'SaveImage', inputs: { images: ['15', 0], filename_prefix: 'pose_studio/result' } },
  '20': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['1', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 16 } },
  '21': { class_type: 'VAEEncode', inputs: { pixels: ['20', 0], vae: ['9', 0] } },
  '22': { class_type: 'ImageScaleToTotalPixels', inputs: { image: ['2', 0], upscale_method: 'lanczos', megapixels: 1.0, resolution_steps: 16 } },
  '23': { class_type: 'VAEEncode', inputs: { pixels: ['22', 0], vae: ['9', 0] } },
  '24': { class_type: 'ReferenceLatent', inputs: { conditioning: ['12', 0], latent: ['21', 0] } },
  '25': { class_type: 'ReferenceLatent', inputs: { conditioning: ['24', 0], latent: ['23', 0] } },
  '26': { class_type: 'ReferenceLatent', inputs: { conditioning: ['13', 0], latent: ['21', 0] } },
  '27': { class_type: 'ReferenceLatent', inputs: { conditioning: ['26', 0], latent: ['23', 0] } },
};

function loadBuiltinWorkflow(): Record<string, unknown> {
  const candidates = [
    new URL('../../../src/workflows/qwen_image_edit_2509_3img_gguf.api.json', import.meta.url),
    path.resolve(process.cwd(), 'src/workflows/qwen_image_edit_2509_3img_gguf.api.json'),
    path.resolve(process.cwd(), '../src/workflows/qwen_image_edit_2509_3img_gguf.api.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      }
    } catch {
      // ignore and try next candidate
    }
  }
  return FALLBACK_QWEN_WORKFLOW;
}

export function getIsoWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export class RenderServiceError extends Error {
  public constructor(public readonly code: string, message: string, public readonly status = 422) {
    super(message);
    this.name = 'RenderServiceError';
  }
}

export type RecipeInputRequest = {
  inputKind: string;
  assetId?: string | null;
  wardrobeItemVersionId?: string | null;
  outfitVersionId?: string | null;
  snapshot?: unknown;
  position?: number;
};

export type CreateRecipeRequest = {
  name: string;
  version?: number;
  recipe: unknown;
  inputs?: RecipeInputRequest[];
};

export type PoseMode = 'dwpose' | 'original';

export type CreateTaskRequest = Omit<RenderSnapshotRequest, 'recipeId' | 'recipeVersion'> & {
  recipeId?: string;
  recipeVersion?: number;
  /** Legacy clients may send this field, but it is always rejected. */
  workflow?: unknown;
  idempotencyKey?: string;
  quality?: RenderQuality;
  poseMode?: PoseMode;
  outfitId?: string;
  bindToOutfit?: boolean;
};

export type RenderTaskView = {
  task: TaskRecord;
  job: ComfyJobRecord | null;
  results: ResultRecord[];
  quality?: RenderQuality;
  creditCost?: number;
  remainingCredits?: number;
  reused?: boolean;
  outcome?: 'accepted' | 'unknown_submission' | 'temporary' | 'terminal_failure';
  error?: string;
};

export type ReconcileView = RenderTaskView & {
  waiting?: boolean;
  retryable?: boolean;
  error?: string;
  errorCode?: 'unknown_submission' | 'temporary' | 'terminal_failure' | 'output_conflict';
  outcome?: 'accepted' | 'unknown_submission' | 'temporary' | 'terminal_failure';
};

export type RenderQueueStatus = {
  online: boolean;
  runningCount: number;
  pendingCount: number;
  comfyUrl: string | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compactRecord(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new RenderServiceError('INVALID_JSON', 'Value must be JSON serializable');
  }
}

function freezeDeep<T>(value: T, seen = new Set<object>()): T {
  if (value && typeof value === 'object' && !seen.has(value as object)) {
    seen.add(value as object);
    for (const child of Object.values(value as Record<string, unknown>)) freezeDeep(child, seen);
    Object.freeze(value);
  }
  return value;
}

const SECRET_KEY = /(api[_-]?key|token|secret|password|authorization)/i;
const ABSOLUTE_PATH = /^(?:file:\/\/|[A-Za-z]:[\\/]|[\\/]{1,2})/;

function sanitizePublic<T>(value: T): T {
  const visit = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(visit);
    if (isObject(current)) {
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(current)) {
        if (SECRET_KEY.test(key)) result[key] = '[REDACTED]';
        else result[key] = visit(child);
      }
      return result;
    }
    if (typeof current === 'string' && ABSOLUTE_PATH.test(current)) return '[REDACTED_PATH]';
    return current;
  };
  return visit(value) as T;
}

function safePromptId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function taskFingerprint(request: {
  recipeId: string;
  recipeVersion: number;
  assetId?: string;
  wardrobeItemVersionId?: string;
  outfitVersionId?: string;
  wardrobeAssetId?: string;
  poseAssetId?: string;
  poseVariant?: string;
  prompt?: string;
  seed?: number;
  quality: RenderQuality;
  outfitId: string | null;
  bindToOutfit: boolean;
}): string {
  const payload = cloneJson({
    recipeId: request.recipeId,
    recipeVersion: request.recipeVersion,
    assetId: request.assetId ?? null,
    wardrobeItemVersionId: request.wardrobeItemVersionId ?? null,
    outfitVersionId: request.outfitVersionId ?? null,
    wardrobeAssetId: request.wardrobeAssetId ?? null,
    poseAssetId: request.poseAssetId ?? null,
    poseVariant: request.poseVariant ?? null,
    prompt: request.prompt ?? null,
    seed: request.seed ?? null,
    quality: request.quality,
    outfitId: request.outfitId,
    bindToOutfit: request.bindToOutfit,
  });
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function queueItemPromptId(item: unknown): string | undefined {
  if (!Array.isArray(item) || item.length < 2) return undefined;
  const candidate = item[1];
  return safePromptId(candidate) ? candidate : undefined;
}

type LoadImageNode = { class_type?: unknown; inputs?: Record<string, unknown> };

function rewriteLoadImageNodes(recipe: unknown, filenames: readonly string[], poseVariant: 'original' | 'depth'): Record<string, unknown> {
  if (!isObject(recipe)) throw new RenderServiceError('RECIPE_GRAPH_INVALID', 'Persisted recipe graph must be an object', 422);
  const workflow = cloneJson(recipe);
  const nodes = Object.entries(workflow).filter(([, value]) => isObject(value) && (value as LoadImageNode).class_type === 'LoadImage');
  const baseNodes = nodes.filter(([, value]) => {
    const meta = isObject(value) && isObject(value._meta) ? value._meta : undefined;
    const studio = meta && isObject(meta.studio) ? meta.studio : undefined;
    return studio?.imageRole !== 'pose_depth';
  });
  if (baseNodes.length < 3) throw new RenderServiceError('RECIPE_GRAPH_INVALID', 'Persisted recipe graph does not contain three base LoadImage nodes', 422);
  baseNodes.slice(0, 3).forEach(([id, value], position) => {
    const node = value as LoadImageNode;
    if (!isObject(node.inputs)) throw new RenderServiceError('RECIPE_GRAPH_INVALID', `LoadImage node ${id} has no inputs`, 422);
    node.inputs.image = filenames[position];
  });
  if (poseVariant === 'depth') {
    const depthNode = nodes.find(([, value]) => {
      const meta = isObject(value) && isObject(value._meta) ? value._meta : undefined;
      const studio = meta && isObject(meta.studio) ? meta.studio : undefined;
      return studio?.imageRole === 'pose_depth';
    });
    if (!depthNode || filenames.length < 4) {
      throw new RenderServiceError('POSE_VARIANT_INCOMPATIBLE', 'Depth pose rendering requires a dedicated pose_depth LoadImage node', 422);
    }
    const node = depthNode[1] as LoadImageNode;
    if (!isObject(node.inputs)) throw new RenderServiceError('RECIPE_GRAPH_INVALID', `LoadImage node ${depthNode[0]} has no inputs`, 422);
    node.inputs.image = filenames[3];
  }
  return workflow;
}

export function rewriteWorkflowParameters(
  workflowInput: Record<string, unknown>,
  params: { prompt?: string; seed?: number; quality: RenderQuality; poseMode?: PoseMode },
): { workflow: Record<string, unknown>; resolvedSeed?: number } {
  const workflow = cloneJson(workflowInput);
  const preset = QUALITY_PRESETS[params.quality];

  const node10 = workflow['10'];
  if (isObject(node10) && node10.class_type === 'ImageScaleToTotalPixels' && isObject(node10.inputs) && Object.hasOwn(node10.inputs, 'megapixels')) {
    node10.inputs.megapixels = preset.megapixels;
  }

  const node12 = workflow['12'];
  if (isObject(node12) && node12.class_type === 'TextEncodeQwenImageEditPlus' && isObject(node12.inputs) && Object.hasOwn(node12.inputs, 'prompt')) {
    node12.inputs.prompt = params.prompt && params.prompt.trim() !== '' ? params.prompt : DEFAULT_TRYON_PROMPT;
  }

  // Empirical DWPose mode: extract pose skeleton from 3D depth mannequin or real photo (Node 3 -> Node 30 DWPreprocessor -> image3)
  if (params.poseMode === 'dwpose' && isObject(workflow['3']) && isObject(node12) && isObject(node12.inputs) && Object.hasOwn(node12.inputs, 'image3')) {
    workflow['30'] = {
      class_type: 'DWPreprocessor',
      inputs: {
        image: ['3', 0],
        detect_hand: 'enable',
        detect_body: 'enable',
        detect_face: 'disable',
        resolution: 768,
        bbox_detector: 'yolox_l.onnx',
        pose_estimator: 'dw-ll_ucoco_384.onnx',
      },
    };
    node12.inputs.image3 = ['30', 0];
    const node13 = workflow['13'];
    if (isObject(node13) && isObject(node13.inputs) && Object.hasOwn(node13.inputs, 'image3')) {
      node13.inputs.image3 = ['30', 0];
    }
  }

  let resolvedSeed = params.seed;
  const node14 = workflow['14'];
  if (isObject(node14) && node14.class_type === 'KSampler' && isObject(node14.inputs)) {
    if (Object.hasOwn(node14.inputs, 'seed')) {
      if (resolvedSeed === undefined) {
        resolvedSeed = randomInt(1, 2_147_483_647);
      }
      node14.inputs.seed = resolvedSeed;
    }
    if (Object.hasOwn(node14.inputs, 'steps')) {
      node14.inputs.steps = preset.steps;
    }
  }

  return { workflow, resolvedSeed };
}

function outputImages(entry: ComfyHistoryEntry): Array<{ key: string; filename: string; subfolder: string; type: string }> {
  const outputs = entry.outputs ?? {};
  const found: Array<{ key: string; filename: string; subfolder: string; type: string }> = [];
  for (const [nodeKey, output] of Object.entries(outputs)) {
    if (!isObject(output) || !Array.isArray(output.images)) continue;
    output.images.forEach((image, index) => {
      if (!isObject(image) || typeof image.filename !== 'string' || image.filename.length === 0 || image.filename.length > 512) return;
      if (image.type !== 'output' || typeof image.subfolder !== 'string') return;
      if (image.filename === '.' || image.filename === '..' || /[\\/\u0000-\u001f\u007f?&#%]/.test(image.filename)) return;
      found.push({
        key: `${nodeKey}:${index}`,
        filename: image.filename,
        subfolder: image.subfolder,
        type: 'output',
      });
    });
  }
  return found;
}

export class RenderService {
  private readonly render: RenderTasksRepository;
  private readonly assets: AssetsRepository;
  private readonly snapshots: RenderSnapshotResolver;
  private readonly comfyQueue: ComfySerialQueue;
  private readonly businessPreparations = new Map<string, Promise<Record<string, unknown>>>();

  public constructor(private readonly options: {
    database: SqliteDatabase;
    contentStore: ContentAddressedStore;
    comfyClient?: ComfyClient;
    getComfyClient?: () => ComfyClient | undefined;
    comfyQueue?: ComfySerialQueue;
  }) {
    this.render = new RenderTasksRepository(options.database);
    this.assets = new AssetsRepository(options.database);
    this.snapshots = new RenderSnapshotResolver(options.database);
    this.comfyQueue = options.comfyQueue ?? new ComfySerialQueue();
    this.ensureBuiltinRecipe();
  }

  public ensureBuiltinRecipe(): RenderRecipeRecord {
    const existing = this.render.findRecipeById(BUILTIN_TRYON_RECIPE_ID) ??
      this.render.findRecipe(BUILTIN_TRYON_RECIPE_ID, 1);
    if (existing) return existing;

    const workflow = sanitizePublic(cloneJson(loadBuiltinWorkflow()));
    const snapshot = sanitizePublic(cloneJson({
      name: BUILTIN_TRYON_RECIPE_ID,
      version: 1,
      recipe: workflow,
      inputs: [],
    }));
    try {
      return freezeDeep(this.render.createRecipe({
        id: BUILTIN_TRYON_RECIPE_ID,
        name: BUILTIN_TRYON_RECIPE_ID,
        version: 1,
        recipe: workflow,
        snapshot,
        inputs: [],
      }));
    } catch {
      const raced = this.render.findRecipeById(BUILTIN_TRYON_RECIPE_ID) ??
        this.render.findRecipe(BUILTIN_TRYON_RECIPE_ID, 1);
      if (raced) return raced;
      throw new RenderServiceError('BUILTIN_RECIPE_ERROR', 'Failed to initialize builtin render recipe', 500);
    }
  }

  private resolveComfyClient(): ComfyClient | undefined {
    return this.options.getComfyClient ? this.options.getComfyClient() : this.options.comfyClient;
  }

  private getWeeklyBudget(): number {
    try {
      const row = this.options.database
        .prepare("SELECT value_json FROM app_settings WHERE key = 'weeklyBudget'")
        .get() as { value_json: string } | undefined;
      if (row) {
        const parsed = JSON.parse(row.value_json);
        if (typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0) {
          return parsed;
        }
      }
    } catch {
      // ignore and return default
    }
    return DEFAULT_WEEKLY_BUDGET;
  }

  public getRemainingCredits(weekKey = getIsoWeekKey()): number {
    const weeklyBudget = this.getWeeklyBudget();
    const row = this.options.database
      .prepare('SELECT COALESCE(SUM(delta), 0) AS net_delta FROM credit_ledger WHERE week_key = ?')
      .get(weekKey) as { net_delta: number };
    const usedCredits = Math.max(0, -row.net_delta);
    return Math.max(0, weeklyBudget - usedCredits);
  }

  private refundTaskCreditsIfCharged(taskId: string): void {
    this.options.database.transaction(() => {
      const row = this.options.database
        .prepare('SELECT COALESCE(SUM(delta), 0) AS net_for_task, MAX(week_key) AS week_key FROM credit_ledger WHERE task_id = ?')
        .get(taskId) as { net_for_task: number; week_key: string | null };
      if (row.net_for_task < 0) {
        this.options.database
          .prepare(
            `INSERT INTO credit_ledger (id, week_key, delta, reason, task_id, created_at)
             VALUES (?, ?, ?, 'render_refund', ?, ?)`,
          )
          .run(randomUUID(), row.week_key ?? getIsoWeekKey(), -row.net_for_task, taskId, utcNow());
      }
    })();
  }

  public createRecipe(input: CreateRecipeRequest): RenderRecipeRecord {
    if (!isObject(input) || typeof input.name !== 'string' || input.name.trim() === '') {
      throw new RenderServiceError('VALIDATION_ERROR', 'name is required');
    }
    if (!('recipe' in input)) throw new RenderServiceError('VALIDATION_ERROR', 'recipe is required');
    let version = input.version ?? 1;
    if (!Number.isInteger(version) || version <= 0) throw new RenderServiceError('VALIDATION_ERROR', 'version must be a positive integer');
    if (input.inputs !== undefined && !Array.isArray(input.inputs)) throw new RenderServiceError('VALIDATION_ERROR', 'inputs must be an array');
    const inputs = (input.inputs ?? []).map((item, position) => {
      if (!isObject(item) || typeof item.inputKind !== 'string' || item.inputKind.trim() === '') {
        throw new RenderServiceError('VALIDATION_ERROR', 'inputKind is required');
      }
      const refs = [item.assetId, item.wardrobeItemVersionId, item.outfitVersionId].filter((value) => value !== undefined && value !== null);
      if (refs.length > 1) throw new RenderServiceError('VALIDATION_ERROR', 'An input may reference only one persisted source');
      if (item.assetId !== undefined && item.assetId !== null && !this.assets.findById(item.assetId)) {
        throw new RenderServiceError('ASSET_NOT_FOUND', `Asset ${item.assetId} was not found`, 422);
      }
      if (item.wardrobeItemVersionId !== undefined && item.wardrobeItemVersionId !== null && !this.options.database.prepare('SELECT id FROM wardrobe_item_versions WHERE id = ?').get(item.wardrobeItemVersionId)) {
        throw new RenderServiceError('WARDROBE_INPUT_NOT_FOUND', `Wardrobe input ${item.wardrobeItemVersionId} was not found`, 422);
      }
      if (item.outfitVersionId !== undefined && item.outfitVersionId !== null && !this.options.database.prepare('SELECT id FROM outfit_versions WHERE id = ?').get(item.outfitVersionId)) {
        throw new RenderServiceError('OUTFIT_INPUT_NOT_FOUND', `Outfit input ${item.outfitVersionId} was not found`, 422);
      }
      const resolvedPosition = item.position ?? position;
      if (!Number.isInteger(resolvedPosition) || resolvedPosition < 0) throw new RenderServiceError('VALIDATION_ERROR', 'position must be a non-negative integer');
      return {
        inputKind: item.inputKind.trim(),
        assetId: item.assetId ?? null,
        wardrobeItemVersionId: item.wardrobeItemVersionId ?? null,
        outfitVersionId: item.outfitVersionId ?? null,
        snapshot: cloneJson(item.snapshot ?? item),
        position: resolvedPosition,
      };
    });
    const name = input.name.trim();
    const recipe = sanitizePublic(cloneJson(input.recipe));
    const persistedInputs = inputs.map((item) => ({ ...item, snapshot: sanitizePublic(item.snapshot) }));
    while (true) {
      const snapshot = sanitizePublic(cloneJson({ name, version, recipe: input.recipe, inputs }));
      const existing = this.render.findRecipeByNameAndVersion(name, version);
      if (existing) {
        if (JSON.stringify(existing.snapshot) === JSON.stringify(snapshot)) return freezeDeep(existing);
        version += 1;
        continue;
      }
      try {
        return freezeDeep(this.render.createRecipe({ name, version, recipe, snapshot, inputs: persistedInputs }));
      } catch (error) {
        if (error instanceof RenderServiceError) throw error;
        throw new RenderServiceError('RECIPE_CONFLICT', error instanceof Error ? error.message : 'Recipe could not be created', 409);
      }
    }
  }

  private async prepareBusinessWorkflow(
    comfyClient: ComfyClient,
    snapshot: BusinessRenderSnapshot,
    fingerprint: string,
    params: { prompt?: string; seed?: number; quality: RenderQuality; poseMode?: PoseMode },
  ): Promise<{ workflow: Record<string, unknown>; resolvedSeed?: number }> {
    const sources = [snapshot.portrait, snapshot.wardrobeAsset, snapshot.pose] as const;
    const validationFilenames = snapshot.poseVariant === 'depth' ? ['', '', '', ''] : ['', '', ''];
    rewriteLoadImageNodes(snapshot.recipe.recipe, validationFilenames, snapshot.poseVariant);
    const filenames: string[] = [];
    for (const [position, source] of sources.entries()) {
      const extension = /^(png|jpg|jpeg|webp)$/i.test(source.record.extension) ? source.record.extension.toLowerCase().replace('jpeg', 'jpg') : 'png';
      const filename = `business-${fingerprint.slice(0, 24)}-${position}.${extension}`;
      const bytes = await this.options.contentStore.read(source.record.storageKey);
      const uploaded = await comfyClient.uploadImage(bytes, filename);
      filenames.push(uploaded.name);
    }
    const loadRewritten = rewriteLoadImageNodes(snapshot.recipe.recipe, filenames, snapshot.poseVariant);
    return rewriteWorkflowParameters(loadRewritten, params);
  }

  private async prepareBusinessWorkflowOnce(
    key: string,
    comfyClient: ComfyClient,
    snapshot: BusinessRenderSnapshot,
    fingerprint: string,
    params: { prompt?: string; seed?: number; quality: RenderQuality; poseMode?: PoseMode },
  ): Promise<Record<string, unknown>> {
    const existing = this.businessPreparations.get(key);
    if (existing) return existing;
    const preparation = this.prepareBusinessWorkflow(comfyClient, snapshot, fingerprint, params).then((r) => r.workflow);
    this.businessPreparations.set(key, preparation);
    try {
      return await preparation;
    } finally {
      this.businessPreparations.delete(key);
    }
  }

  public async createTask(input: CreateTaskRequest, idempotencyKey?: string): Promise<RenderTaskView> {
    const comfyClient = this.resolveComfyClient();
    if (!comfyClient) {
      throw new RenderServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured', 503);
    }
    if (!isObject(input)) {
      throw new RenderServiceError('VALIDATION_ERROR', 'Task body must be an object');
    }
    if (Object.hasOwn(input, 'workflow')) {
      throw new RenderServiceError('UNTRUSTED_WORKFLOW', 'Client workflow input is not accepted; use persisted recipe and business references', 422);
    }
    const allowedFields = new Set([
      'recipeId', 'recipeVersion', 'assetId', 'wardrobeItemVersionId', 'outfitVersionId',
      'wardrobeAssetId', 'poseAssetId', 'poseVariant', 'poseMode', 'prompt', 'seed', 'idempotencyKey',
      'quality', 'outfitId', 'bindToOutfit',
    ]);
    for (const field of Object.keys(input)) {
      if (!allowedFields.has(field)) throw new RenderServiceError('UNSUPPORTED_INPUT', `Unsupported render task input: ${field}`, 422);
    }

    const poseMode: PoseMode | undefined = input.poseMode;
    if (poseMode !== undefined && poseMode !== 'dwpose' && poseMode !== 'original') {
      throw new RenderServiceError('VALIDATION_ERROR', 'poseMode must be dwpose or original');
    }

    let recipeId: string;
    let recipeVersion: number;
    if (input.recipeId === undefined && input.recipeVersion === undefined) {
      this.ensureBuiltinRecipe();
      recipeId = BUILTIN_TRYON_RECIPE_ID;
      recipeVersion = 1;
    } else {
      if (typeof input.recipeId !== 'string' || input.recipeId.trim() === '') {
        throw new RenderServiceError('VALIDATION_ERROR', 'recipeId is required');
      }
      if (!Number.isInteger(input.recipeVersion) || (input.recipeVersion as number) <= 0) {
        throw new RenderServiceError('VALIDATION_ERROR', 'recipeVersion must be a positive integer');
      }
      recipeId = input.recipeId;
      recipeVersion = input.recipeVersion as number;
    }

    const quality: RenderQuality = input.quality ?? 'standard';
    if (!Object.hasOwn(QUALITY_PRESETS, quality)) {
      throw new RenderServiceError('VALIDATION_ERROR', 'quality must be fast, standard, or hd');
    }
    if (input.outfitId !== undefined && (typeof input.outfitId !== 'string' || input.outfitId.trim() === '')) {
      throw new RenderServiceError('VALIDATION_ERROR', 'outfitId must be a non-empty string');
    }
    if (input.bindToOutfit !== undefined && typeof input.bindToOutfit !== 'boolean') {
      throw new RenderServiceError('VALIDATION_ERROR', 'bindToOutfit must be a boolean');
    }
    if (input.idempotencyKey !== undefined && typeof input.idempotencyKey !== 'string') {
      throw new RenderServiceError('VALIDATION_ERROR', 'idempotencyKey must be a string');
    }
    const requestKey = idempotencyKey ?? input.idempotencyKey;
    if (!requestKey || requestKey.trim() === '') {
      throw new RenderServiceError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required', 400);
    }

    const business =
      input.poseAssetId !== undefined ||
      input.wardrobeItemVersionId !== undefined ||
      input.outfitVersionId !== undefined ||
      input.wardrobeAssetId !== undefined;

    let persisted: RenderSnapshot;
    try {
      const request: RenderSnapshotRequest = {
        recipeId,
        recipeVersion,
        ...(input.assetId === undefined ? {} : { assetId: input.assetId }),
        ...(input.wardrobeItemVersionId === undefined ? {} : { wardrobeItemVersionId: input.wardrobeItemVersionId }),
        ...(input.outfitVersionId === undefined ? {} : { outfitVersionId: input.outfitVersionId }),
        ...(input.wardrobeAssetId === undefined ? {} : { wardrobeAssetId: input.wardrobeAssetId }),
        ...(input.poseAssetId === undefined ? {} : { poseAssetId: input.poseAssetId }),
        ...(input.poseVariant === undefined ? {} : { poseVariant: input.poseVariant }),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.seed === undefined ? {} : { seed: input.seed }),
      };
      persisted = business ? this.snapshots.resolveBusiness(request) : this.snapshots.resolve(request);
    } catch (error) {
      if (error instanceof RenderSnapshotError) {
        const status = error.code === 'RECIPE_NOT_FOUND'
          ? 404
          : error.code === 'PREPROCESS_NOT_READY'
            ? 409
            : 422;
        throw new RenderServiceError(error.code, error.message, status);
      }
      throw error;
    }

    let resolvedOutfitId: string | null = input.outfitId ? input.outfitId.trim() : null;
    if (resolvedOutfitId) {
      const exists = this.options.database
        .prepare('SELECT id FROM outfits WHERE id = ? AND deleted_at IS NULL')
        .get(resolvedOutfitId) as { id: string } | undefined;
      if (!exists) {
        throw new RenderServiceError('OUTFIT_NOT_FOUND', `Outfit ${resolvedOutfitId} was not found`, 422);
      }
    } else if (input.bindToOutfit === true && input.outfitVersionId) {
      const ov = this.options.database
        .prepare('SELECT outfit_id FROM outfit_versions WHERE id = ?')
        .get(input.outfitVersionId) as { outfit_id: string } | undefined;
      if (ov) resolvedOutfitId = ov.outfit_id;
    }
    const bindToOutfit = input.bindToOutfit ?? Boolean(resolvedOutfitId);

    const recipeGraph = persisted.recipe.recipe;
    if (!isObject(recipeGraph)) {
      throw new RenderServiceError('RECIPE_GRAPH_INVALID', 'Persisted recipe graph must be an object', 422);
    }

    const fingerprint = taskFingerprint({
      recipeId: persisted.recipe.id,
      recipeVersion: persisted.recipe.version,
      assetId: input.assetId,
      wardrobeItemVersionId: input.wardrobeItemVersionId,
      outfitVersionId: input.outfitVersionId,
      wardrobeAssetId: input.wardrobeAssetId,
      poseAssetId: input.poseAssetId,
      poseVariant: input.poseVariant,
      ...(poseMode ? { poseMode } : {}),
      prompt: input.prompt,
      seed: input.seed,
      quality,
      outfitId: resolvedOutfitId,
      bindToOutfit,
    });
    const creditCost = QUALITY_PRESETS[quality].credits;
    const snapshot = sanitizePublic(cloneJson({
      recipeId: persisted.recipe.id,
      recipeVersion: persisted.recipe.version,
      persisted,
      requestFingerprint: fingerprint,
      quality,
      ...(poseMode ? { poseMode } : {}),
      creditCost,
      outfitId: resolvedOutfitId,
      bindToOutfit,
    }));

    const existing = this.render.findTaskByIdempotencyKey(requestKey);
    if (existing) {
      if (JSON.stringify(existing.snapshot) !== JSON.stringify(snapshot)) {
        throw new RenderServiceError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different payload', 409);
      }
      return { ...this.view(existing.id), reused: true };
    }

    if (business) {
      const bizSnapshot = persisted as BusinessRenderSnapshot;
      const validationFilenames = bizSnapshot.poseVariant === 'depth' ? ['', '', '', ''] : ['', '', ''];
      rewriteLoadImageNodes(bizSnapshot.recipe.recipe, validationFilenames, bizSnapshot.poseVariant);
    }

    const weekKey = getIsoWeekKey();
    const remainingBefore = this.getRemainingCredits(weekKey);
    if (remainingBefore < creditCost) {
      throw new RenderServiceError(
        'INSUFFICIENT_CREDITS',
        `Insufficient weekly credits: need ${creditCost}, remaining ${remainingBefore}`,
        402,
      );
    }

    const shouldSubmitSync = this.comfyQueue.isIdle() || this.businessPreparations.has(requestKey);
    let workflow: Record<string, unknown>;
    if (shouldSubmitSync) {
      if (business) {
        try {
          workflow = await this.prepareBusinessWorkflowOnce(
            requestKey,
            comfyClient,
            persisted as BusinessRenderSnapshot,
            fingerprint,
            { prompt: input.prompt, seed: input.seed, quality, poseMode },
          );
        } catch (error) {
          if (error instanceof RenderServiceError) throw error;
          if (error instanceof ComfySubmissionRejectedError || (error instanceof ComfyClientError && error.code === 'rejected')) {
            throw new RenderServiceError('COMFY_REJECTED', error.message, 422);
          }
          if (error instanceof ComfyClientError) {
            throw new RenderServiceError('COMFY_UNAVAILABLE', error.message, 503);
          }
          throw error;
        }
      } else {
        workflow = rewriteWorkflowParameters(cloneJson(recipeGraph), {
          prompt: input.prompt,
          seed: input.seed,
          quality,
          poseMode,
        }).workflow;
      }
    } else {
      workflow = rewriteWorkflowParameters(cloneJson(recipeGraph), {
        prompt: input.prompt,
        seed: input.seed,
        quality,
        poseMode,
      }).workflow;
    }

    let created: ReturnType<RenderTasksRepository['createTaskWithComfyJob']>;
    try {
      created = this.options.database.transaction(() => {
        const concurrent = this.render.findTaskByIdempotencyKey(requestKey);
        if (concurrent) {
          if (JSON.stringify(concurrent.snapshot) !== JSON.stringify(snapshot)) {
            throw new RenderServiceError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different payload', 409);
          }
          const concurrentJob = this.render.listComfyJobs(concurrent.id)[0];
          if (!concurrentJob) {
            throw new Error(`Task ${concurrent.id} has no Comfy job`);
          }
          return { task: concurrent, job: concurrentJob, reused: true };
        }
        const res = this.render.createTaskWithComfyJob({
          task: { kind: 'render', status: 'pending', snapshot, idempotencyKey: requestKey },
          job: {
            externalJobId: null,
            status: 'pending',
            workflow,
            snapshot: { recipeId: persisted.recipe.id, recipeVersion: persisted.recipe.version, requestFingerprint: fingerprint },
          },
        });
        if (!res.reused) {
          const remaining = this.getRemainingCredits(weekKey);
          if (remaining < creditCost) {
            throw new RenderServiceError('INSUFFICIENT_CREDITS', `Insufficient weekly credits: need ${creditCost}, remaining ${remaining}`, 402);
          }
          this.render.updateTaskMeta(res.task.id, {
            outfitId: resolvedOutfitId,
            quality,
            creditCost,
          });
          this.options.database
            .prepare(
              `INSERT INTO credit_ledger (id, week_key, delta, reason, task_id, created_at)
               VALUES (?, ?, ?, 'render_charge', ?, ?)`,
            )
            .run(randomUUID(), weekKey, -creditCost, res.task.id, utcNow());
          res.task = this.render.findTaskById(res.task.id) ?? res.task;
        }
        return res;
      })();
    } catch (error) {
      if (error instanceof RenderServiceError) throw error;
      if (
        error instanceof Error &&
        (/UNIQUE constraint failed: tasks\.idempotency_key/i.test(error.message) ||
          /Task idempotency conflict/i.test(error.message))
      ) {
        const concurrent = this.render.findTaskByIdempotencyKey(requestKey);
        if (concurrent && JSON.stringify(concurrent.snapshot) === JSON.stringify(snapshot)) {
          return { ...this.view(concurrent.id), reused: true };
        }
        throw new RenderServiceError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different payload', 409);
      }
      throw error;
    }

    if (created.reused) return { ...this.view(created.task.id), reused: true };
    const task = created.task;
    const job = created.job;

    const acquired = shouldSubmitSync && this.comfyQueue.tryAcquireTask(task.id);
    if (!acquired) {
      this.comfyQueue.enqueueTaskDispatch(task.id, async () => {
        await this.dispatchQueuedTask(task.id, job.id, persisted, fingerprint, {
          prompt: input.prompt,
          seed: input.seed,
          quality,
          poseMode,
        }, business);
      });
      return this.view(task.id);
    }

    try {
      const submitted = await comfyClient.submitPrompt(workflow);
      this.render.updateComfyJobExternalId(job.id, submitted.promptId);
      this.render.updateComfyJobStatus(job.id, 'queued');
      this.render.updateTaskStatus(task.id, 'queued');
    } catch (error) {
      if (error instanceof ComfySubmissionRejectedError) {
        this.render.updateComfyJobStatus(job.id, 'failed');
        this.render.updateTaskStatus(task.id, 'failed');
        this.refundTaskCreditsIfCharged(task.id);
        this.comfyQueue.releaseTask(task.id);
        throw new RenderServiceError('COMFY_REJECTED', error.message, 422);
      }
      if (error instanceof ComfySubmissionUnknownError || (error instanceof ComfyClientError && error.code === 'unknown_submission')) {
        return { ...this.view(task.id), outcome: 'unknown_submission', error: error.message };
      }
      if (error instanceof ComfyClientError && (error.code === 'temporary' || error.code === 'unavailable')) {
        if (error.code === 'unavailable') this.comfyQueue.releaseTask(task.id);
        return { ...this.view(task.id), outcome: 'temporary', error: error.message };
      }
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(task.id, 'failed');
      this.refundTaskCreditsIfCharged(task.id);
      this.comfyQueue.releaseTask(task.id);
      throw new RenderServiceError('COMFY_UNAVAILABLE', 'ComfyUI submission failed', 503);
    }
    return this.view(task.id);
  }

  private async dispatchQueuedTask(
    taskId: string,
    jobId: string,
    persisted: RenderSnapshot,
    fingerprint: string,
    params: { prompt?: string; seed?: number; quality: RenderQuality; poseMode?: PoseMode },
    business: boolean,
  ): Promise<void> {
    try {
      const currentTask = this.render.findTaskById(taskId);
      if (!currentTask || currentTask.status !== 'pending') {
        this.comfyQueue.releaseTask(taskId);
        return;
      }
      const comfyClient = this.resolveComfyClient();
      if (!comfyClient) {
        this.render.updateComfyJobStatus(jobId, 'failed');
        this.render.updateTaskStatus(taskId, 'failed');
        this.refundTaskCreditsIfCharged(taskId);
        this.comfyQueue.releaseTask(taskId);
        return;
      }

      let workflow: Record<string, unknown>;
      if (business) {
        workflow = (await this.prepareBusinessWorkflow(comfyClient, persisted as BusinessRenderSnapshot, fingerprint, params)).workflow;
      } else {
        workflow = rewriteWorkflowParameters(cloneJson(persisted.recipe.recipe as Record<string, unknown>), params).workflow;
      }
      const beforeSubmit = this.render.findTaskById(taskId);
      if (!beforeSubmit || beforeSubmit.status !== 'pending') {
        this.comfyQueue.releaseTask(taskId);
        return;
      }
      this.render.updateComfyJobWorkflow(jobId, workflow);
      const submitted = await comfyClient.submitPrompt(workflow);
      const afterCheck = this.render.findTaskById(taskId);
      if (!afterCheck || afterCheck.status === 'cancelled') {
        await comfyClient.deleteQueueItems([submitted.promptId]).catch(() => undefined);
        this.comfyQueue.releaseTask(taskId);
        return;
      }
      this.render.updateComfyJobExternalId(jobId, submitted.promptId);
      this.render.updateComfyJobStatus(jobId, 'queued');
      this.render.updateTaskStatus(taskId, 'queued');
    } catch (error) {
      const afterError = this.render.findTaskById(taskId);
      if (afterError?.status === 'cancelled') {
        this.comfyQueue.releaseTask(taskId);
        return;
      }
      if (error instanceof ComfySubmissionUnknownError || (error instanceof ComfyClientError && error.code === 'unknown_submission')) {
        return;
      }
      this.render.updateComfyJobStatus(jobId, 'failed');
      this.render.updateTaskStatus(taskId, 'failed');
      this.refundTaskCreditsIfCharged(taskId);
      this.comfyQueue.releaseTask(taskId);
    } finally {
      this.comfyQueue.markDispatchFinished(taskId);
    }
  }

  public listTasks(limit = 20, offset = 0): RenderTaskView[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const safeOffset = Math.max(0, Math.floor(offset));
    return this.render.listTasksPage(safeLimit, safeOffset).map((task) => this.view(task.id));
  }

  public async getQueueStatus(): Promise<RenderQueueStatus> {
    const client = this.resolveComfyClient();
    if (!client) {
      return { online: false, runningCount: 0, pendingCount: 0, comfyUrl: null };
    }
    const comfyUrl = client.getBaseUrl();
    try {
      const queue = await client.getQueue({ timeoutMs: 5000 });
      return {
        online: true,
        runningCount: Array.isArray(queue.queue_running) ? queue.queue_running.length : 0,
        pendingCount: (Array.isArray(queue.queue_pending) ? queue.queue_pending.length : 0) + this.comfyQueue.getPendingCount(),
        comfyUrl,
      };
    } catch {
      return { online: false, runningCount: 0, pendingCount: 0, comfyUrl };
    }
  }

  public async cancelTask(id: string): Promise<RenderTaskView> {
    const current = this.view(id);
    if (current.task.status === 'cancelled') {
      return { ...current, remainingCredits: this.getRemainingCredits() };
    }
    if (current.task.status === 'succeeded' || current.task.status === 'failed') {
      throw new RenderServiceError('TASK_ALREADY_TERMINAL', 'Completed or failed tasks cannot be cancelled', 409);
    }

    const wasDispatching = this.comfyQueue.isDispatching(id);
    this.comfyQueue.removePendingTask(id);
    const client = this.resolveComfyClient();
    const externalJobId = current.job?.externalJobId;
    if (client && externalJobId) {
      await client.deleteQueueItems([externalJobId]).catch(() => undefined);
      let shouldInterrupt = current.task.status === 'running';
      if (!shouldInterrupt) {
        const queue = await client.getQueue({ timeoutMs: 5000 }).catch(() => undefined);
        if (
          queue &&
          Array.isArray(queue.queue_running) &&
          queue.queue_running.some((item) => queueItemPromptId(item) === externalJobId)
        ) {
          shouldInterrupt = true;
        }
      }
      if (shouldInterrupt) {
        await client.interrupt().catch(() => undefined);
      }
    }

    this.options.database.transaction(() => {
      const freshTask = this.render.findTaskById(id);
      if (!freshTask) {
        throw new RenderServiceError('TASK_NOT_FOUND', 'Task was not found', 404);
      }
      if (freshTask.status === 'cancelled') {
        return;
      }
      if (freshTask.status === 'succeeded' || freshTask.status === 'failed') {
        throw new RenderServiceError('TASK_ALREADY_TERMINAL', 'Completed or failed tasks cannot be cancelled', 409);
      }
      const freshJob = this.render.listComfyJobs(id)[0] ?? null;
      if (freshJob && freshJob.status !== 'cancelled' && freshJob.status !== 'succeeded' && freshJob.status !== 'failed') {
        this.render.updateComfyJobStatus(freshJob.id, 'cancelled');
      }
      this.render.updateTaskStatus(id, 'cancelled');
      this.refundTaskCreditsIfCharged(id);
    })();

    if (!wasDispatching) {
      this.comfyQueue.releaseTask(id);
    }
    return this.view(id);
  }

  public view(id: string): RenderTaskView {
    const task = this.render.findTaskById(id);
    if (!task) throw new RenderServiceError('TASK_NOT_FOUND', 'Task was not found', 404);
    const job = this.render.listComfyJobs(id)[0] ?? null;
    const sanitizedTask = sanitizePublic(task);
    return {
      task: sanitizedTask,
      job: job ? sanitizePublic(job) : null,
      results: sanitizePublic(this.render.listResults(id)),
      quality: sanitizedTask.quality,
      creditCost: sanitizedTask.creditCost,
      remainingCredits: this.getRemainingCredits(),
    };
  }

  public findTaskByIdempotencyKey(key: string): RenderTaskView | undefined {
    const task = this.render.findTaskByIdempotencyKey(key);
    return task ? this.view(task.id) : undefined;
  }

  public listResults(taskId: string): ResultRecord[] {
    return this.render.listResults(taskId);
  }

  public listAssets(): AssetRecord[] {
    return this.assets.list();
  }

  public async reconcileTask(id: string, recovery?: { promptId?: string; clientId?: string }): Promise<ReconcileView> {
    let current = this.view(id);
    let job = current.job;
    if (current.task.status === 'cancelled' || job?.status === 'cancelled') {
      this.comfyQueue.releaseTask(id);
      return current;
    }
    if (job && (job.status === 'succeeded' || job.status === 'failed')) {
      this.comfyQueue.releaseTask(id);
      return current;
    }
    if (!job?.externalJobId && recovery?.promptId === undefined && (this.comfyQueue.isQueuedForDispatch(id) || this.comfyQueue.isDispatching(id))) {
      return { ...current, waiting: true, retryable: false };
    }

    const comfyClient = this.resolveComfyClient();
    if (!comfyClient) {
      throw new RenderServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured', 503);
    }

    if (!job?.externalJobId) {
      if (recovery?.promptId !== undefined) {
        if (!safePromptId(recovery.promptId)) throw new RenderServiceError('INVALID_PROMPT_ID', 'promptId is invalid', 422);
        this.render.updateComfyJobExternalId(job?.id ?? '', recovery.promptId);
        if (job) this.render.updateComfyJobStatus(job.id, 'queued');
        this.render.updateTaskStatus(id, 'queued');
        current = this.view(id);
        job = current.job;
      } else {
        return { ...current, waiting: false, retryable: true, outcome: 'unknown_submission', errorCode: 'unknown_submission', error: 'Submission outcome is unknown; provide the known promptId to reconcile without resubmitting' };
      }
    }
    if (!job?.externalJobId) return { ...current, waiting: false, retryable: true, outcome: 'unknown_submission', errorCode: 'unknown_submission', error: 'Submission outcome is unknown' };
    if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled') {
      this.comfyQueue.releaseTask(id);
      return current;
    }
    let history: ComfyHistoryEntry | undefined;
    try {
      history = await comfyClient.getHistory(job.externalJobId);
    } catch (error) {
      if (!(error instanceof ComfyClientError)) throw error;
      return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'temporary', error: error.message };
    }
    if (!history) {
      try {
        const queue = await comfyClient.getQueue();
        if (this.render.findTaskById(id)?.status === 'cancelled') {
          this.comfyQueue.releaseTask(id);
          return this.view(id);
        }
        const running = queue.queue_running.some((item) => queueItemPromptId(item) === job?.externalJobId);
        const pending = queue.queue_pending.some((item) => queueItemPromptId(item) === job?.externalJobId);
        if (!running && !pending) {
          return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'temporary', error: 'Prompt is not present in history or queue; retry reconciliation or attach a known promptId' };
        }
        const next = running ? 'running' : 'queued';
        this.render.updateComfyJobStatus(job.id, next);
        this.render.updateTaskStatus(id, next);
        return this.view(id);
      } catch (error) {
        return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'temporary', error: error instanceof Error ? error.message : 'ComfyUI queue is unavailable' };
      }
    }
    if (this.render.findTaskById(id)?.status === 'cancelled') {
      this.comfyQueue.releaseTask(id);
      return this.view(id);
    }
    const status = history.status?.status_str?.toLowerCase();
    if (history.status?.completed !== true && status !== 'success' && status !== 'error' && status !== 'failed') {
      this.render.updateComfyJobStatus(job.id, 'running');
      this.render.updateTaskStatus(id, 'running');
      return this.view(id);
    }
    if (status === 'error' || status === 'failed') {
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(id, 'failed');
      this.refundTaskCreditsIfCharged(id);
      this.comfyQueue.releaseTask(id);
      return { ...this.view(id), outcome: 'terminal_failure', errorCode: 'terminal_failure', error: 'ComfyUI execution failed' };
    }
    const outputs = outputImages(history);
    if (outputs.length === 0) {
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(id, 'failed');
      this.refundTaskCreditsIfCharged(id);
      this.comfyQueue.releaseTask(id);
      return { ...this.view(id), retryable: true, outcome: 'temporary', errorCode: 'temporary', error: 'ComfyUI completed without valid output images' };
    }
    if (this.view(id).task.status === 'queued' || this.view(id).task.status === 'pending') this.render.updateTaskStatus(id, 'running');
    const taskSnapshot = current.task.snapshot;
    const persistedSnapshot = isObject(taskSnapshot) && isObject(taskSnapshot.persisted) ? taskSnapshot.persisted : undefined;
    const recipeProvenance = persistedSnapshot && isObject(persistedSnapshot.recipe)
      ? {
          recipeId: typeof persistedSnapshot.recipe.id === 'string' ? persistedSnapshot.recipe.id : undefined,
          recipeVersion: typeof persistedSnapshot.recipe.version === 'number' ? persistedSnapshot.recipe.version : undefined,
          inputRefs: compactRecord({
            portraitAssetId: isObject(persistedSnapshot.portrait) && isObject(persistedSnapshot.portrait.record) ? persistedSnapshot.portrait.record.id : undefined,
            wardrobeAssetId: isObject(persistedSnapshot.wardrobeAsset) && isObject(persistedSnapshot.wardrobeAsset.record) ? persistedSnapshot.wardrobeAsset.record.id : undefined,
            wardrobeItemVersionId: isObject(persistedSnapshot.wardrobe) && isObject(persistedSnapshot.wardrobe.version) ? persistedSnapshot.wardrobe.version.id : undefined,
            outfitVersionId: isObject(persistedSnapshot.outfit) && isObject(persistedSnapshot.outfit.record) ? persistedSnapshot.outfit.record.id : undefined,
            poseAssetId: isObject(persistedSnapshot.pose) && isObject(persistedSnapshot.pose.record) ? persistedSnapshot.pose.record.id : undefined,
          }),
        }
      : undefined;
    for (const output of outputs) {
      if (this.render.findResultByOutputKey(id, output.key)) continue;
      try {
        const downloaded = await comfyClient.getView(output.filename, output.subfolder, output.type);
        const stored = await this.options.contentStore.put(downloaded.bytes, output.filename, downloaded.mimeType);
        const existing = this.assets.findBySha256(stored.sha256);
        if (existing && existing.kind !== 'generated') {
          return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'output_conflict', error: 'Output bytes already belong to a non-generated asset' };
        }
        const asset = existing ?? this.assets.create({ kind: 'generated', source: `comfyui:${job.externalJobId}`, sha256: stored.sha256, mime: stored.mime, extension: stored.extension, byteSize: stored.byteSize, width: stored.width, height: stored.height, storageKey: stored.storageKey, metadataStatus: 'parsed' });
        this.render.createResult({ taskId: id, comfyJobId: job.id, assetId: asset.id, outputKey: output.key, idempotencyKey: `${job.id}:${output.key}`, status: 'succeeded', snapshot: sanitizePublic({ output, assetId: asset.id, source: 'generated', taskId: id, provenance: recipeProvenance }) });
      } catch (error) {
        return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'temporary', error: error instanceof Error ? error.message : 'Output download failed' };
      }
    }
    if (this.render.findTaskById(id)?.status === 'cancelled') {
      this.comfyQueue.releaseTask(id);
      return this.view(id);
    }
    this.render.updateComfyJobStatus(job.id, 'succeeded');
    this.render.updateTaskStatus(id, 'succeeded');
    this.comfyQueue.releaseTask(id);

    const view = this.view(id);
    this.bindResultToOutfitIfConfigured(view, job);
    return view;
  }

  private bindResultToOutfitIfConfigured(view: RenderTaskView, job: ComfyJobRecord): void {
    const taskSnap = isObject(view.task.snapshot) ? view.task.snapshot : undefined;
    const targetOutfitId = view.task.outfitId ?? (typeof taskSnap?.outfitId === 'string' ? taskSnap.outfitId : null);
    const shouldBind = targetOutfitId !== null && taskSnap?.bindToOutfit !== false;
    if (!shouldBind || !targetOutfitId) return;

    const firstResult = view.results[0];
    if (!firstResult?.assetId) return;

    const persisted = isObject(taskSnap?.persisted) ? taskSnap.persisted : undefined;
    const portraitId = isObject(persisted?.portrait) && isObject(persisted.portrait.record) && typeof persisted.portrait.record.id === 'string'
      ? persisted.portrait.record.id
      : '';
    const poseId = isObject(persisted?.pose) && isObject(persisted.pose.record) && typeof persisted.pose.record.id === 'string'
      ? persisted.pose.record.id
      : '';
    const node14 = isObject(job.workflow) && isObject(job.workflow['14']) && isObject(job.workflow['14'].inputs)
      ? job.workflow['14'].inputs
      : undefined;
    const seed = node14 && node14.seed !== undefined
      ? String(node14.seed)
      : isObject(persisted?.parameters) && persisted.parameters.seed !== undefined
        ? String(persisted.parameters.seed)
        : '';

    const meta = {
      portrait: portraitId,
      pose: poseId,
      quality: view.task.quality,
      seed,
      generatedAt: utcNow(),
    };
    this.options.database
      .prepare(
        `UPDATE outfits
            SET try_on_asset_id = ?,
                try_on_result_id = ?,
                try_on_meta_json = ?,
                updated_at = ?
          WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(firstResult.assetId, firstResult.id, JSON.stringify(meta), utcNow(), targetOutfitId);
  }

  public get taskRepository(): RenderTasksRepository {
    return this.render;
  }
}
