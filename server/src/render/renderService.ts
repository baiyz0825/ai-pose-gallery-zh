import { createHash } from 'node:crypto';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository, type AssetRecord } from '../db/repositories/assetsRepository.js';
import {
  RenderTasksRepository,
  type ComfyJobRecord,
  type RenderRecipeRecord,
  type ResultRecord,
  type TaskRecord,
} from '../db/repositories/renderTasksRepository.js';
import { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import {
  ComfyClient,
  ComfyClientError,
  ComfySubmissionRejectedError,
  ComfySubmissionUnknownError,
  type ComfyHistoryEntry,
} from './comfyClient.js';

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

export type CreateTaskRequest = {
  recipeId: string;
  workflow: Record<string, unknown>;
  inputs?: unknown;
  apiKey?: string;
  idempotencyKey?: string;
};

export type RenderTaskView = {
  task: TaskRecord;
  job: ComfyJobRecord | null;
  results: ResultRecord[];
};

export type ReconcileView = RenderTaskView & { waiting?: boolean; error?: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

function taskFingerprint(request: CreateTaskRequest): string {
  const payload = cloneJson({ recipeId: request.recipeId, workflow: request.workflow, inputs: request.inputs ?? null });
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function outputImages(entry: ComfyHistoryEntry): Array<{ key: string; filename: string; subfolder: string; type: string }> {
  const outputs = entry.outputs ?? {};
  const found: Array<{ key: string; filename: string; subfolder: string; type: string }> = [];
  for (const [nodeKey, output] of Object.entries(outputs)) {
    if (!isObject(output) || !Array.isArray(output.images)) continue;
    output.images.forEach((image, index) => {
      if (!isObject(image) || typeof image.filename !== 'string') return;
      found.push({
        key: `${nodeKey}:${index}`,
        filename: image.filename,
        subfolder: typeof image.subfolder === 'string' ? image.subfolder : '',
        type: typeof image.type === 'string' ? image.type : 'output',
      });
    });
  }
  return found;
}

export class RenderService {
  private readonly render: RenderTasksRepository;
  private readonly assets: AssetsRepository;

  public constructor(private readonly options: {
    database: SqliteDatabase;
    contentStore: ContentAddressedStore;
    comfyClient: ComfyClient;
  }) {
    this.render = new RenderTasksRepository(options.database);
    this.assets = new AssetsRepository(options.database);
  }

  public createRecipe(input: CreateRecipeRequest): RenderRecipeRecord {
    if (!isObject(input) || typeof input.name !== 'string' || input.name.trim() === '') {
      throw new RenderServiceError('VALIDATION_ERROR', 'name is required');
    }
    if (!('recipe' in input)) throw new RenderServiceError('VALIDATION_ERROR', 'recipe is required');
    const version = input.version ?? 1;
    if (!Number.isInteger(version) || version <= 0) throw new RenderServiceError('VALIDATION_ERROR', 'version must be a positive integer');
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
    try {
      return freezeDeep(this.render.createRecipe({
        name: input.name.trim(),
        version,
        recipe: cloneJson(input.recipe),
        snapshot: cloneJson({ name: input.name.trim(), version, recipe: input.recipe, inputs }),
        inputs,
      }));
    } catch (error) {
      if (error instanceof RenderServiceError) throw error;
      throw new RenderServiceError('RECIPE_CONFLICT', error instanceof Error ? error.message : 'Recipe could not be created', 409);
    }
  }

  public async createTask(input: CreateTaskRequest, idempotencyKey?: string): Promise<RenderTaskView> {
    const requestKey = idempotencyKey ?? input.idempotencyKey;
    if (!requestKey || requestKey.trim() === '') throw new RenderServiceError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required', 400);
    if (!isObject(input) || typeof input.recipeId !== 'string' || !isObject(input.workflow)) throw new RenderServiceError('VALIDATION_ERROR', 'recipeId and workflow are required');
    const recipe = this.render.findRecipeById(input.recipeId);
    if (!recipe) throw new RenderServiceError('RECIPE_NOT_FOUND', 'Recipe was not found', 404);
    const fingerprint = taskFingerprint(input);
    const snapshot = cloneJson({ recipeId: recipe.id, recipeVersion: recipe.version, workflow: input.workflow, inputs: input.inputs ?? null, requestFingerprint: fingerprint });
    const existing = this.render.findTaskByIdempotencyKey(requestKey);
    if (existing) {
      if (JSON.stringify(existing.snapshot) !== JSON.stringify(snapshot)) throw new RenderServiceError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different payload', 409);
      return this.view(existing.id);
    }
    const created = this.render.createTaskWithComfyJob({
      task: { kind: 'render', status: 'pending', snapshot, idempotencyKey: requestKey },
      job: { externalJobId: null, status: 'pending', workflow: input.workflow, snapshot: { recipeId: recipe.id, recipeVersion: recipe.version, requestFingerprint: fingerprint } },
    });
    const task = created.task;
    const job = created.job;
    try {
      const submitted = await this.options.comfyClient.submitPrompt(input.workflow);
      this.render.updateComfyJobExternalId(job.id, submitted.promptId);
      this.render.updateComfyJobStatus(job.id, 'queued');
      this.render.updateTaskStatus(task.id, 'queued');
    } catch (error) {
      if (error instanceof ComfySubmissionRejectedError) {
        this.render.updateComfyJobStatus(job.id, 'failed');
        this.render.updateTaskStatus(task.id, 'failed');
        throw new RenderServiceError('COMFY_REJECTED', error.message, 422);
      }
      if (error instanceof ComfySubmissionUnknownError || (error instanceof ComfyClientError && error.code === 'unknown_submission')) {
        return this.view(task.id);
      }
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(task.id, 'failed');
      throw new RenderServiceError('COMFY_UNAVAILABLE', 'ComfyUI submission failed', 503);
    }
    return this.view(task.id);
  }

  public view(id: string): RenderTaskView {
    const task = this.render.findTaskById(id);
    if (!task) throw new RenderServiceError('TASK_NOT_FOUND', 'Task was not found', 404);
    return { task, job: this.render.listComfyJobs(id)[0] ?? null, results: this.render.listResults(id) };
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

  public async reconcileTask(id: string): Promise<ReconcileView> {
    const current = this.view(id);
    const job = current.job;
    if (!job?.externalJobId) return { ...current, waiting: true, error: 'Submission has no external job id; wait for a known submission result' };
    if (job.status === 'succeeded' || job.status === 'failed') return current;
    let history: ComfyHistoryEntry | undefined;
    try {
      history = await this.options.comfyClient.getHistory(job.externalJobId);
    } catch (error) {
      if (!(error instanceof ComfyClientError)) throw error;
      return { ...this.view(id), waiting: true, error: error.message };
    }
    if (!history) {
      try {
        const queue = await this.options.comfyClient.getQueue();
        const queued = queue.queue_running.concat(queue.queue_pending).some((item) => JSON.stringify(item).includes(job.externalJobId as string));
        const next = queued && queue.queue_running.some((item) => JSON.stringify(item).includes(job.externalJobId as string)) ? 'running' : 'queued';
        this.render.updateComfyJobStatus(job.id, next);
        this.render.updateTaskStatus(id, next);
        return this.view(id);
      } catch (error) {
        return { ...this.view(id), waiting: true, error: error instanceof Error ? error.message : 'ComfyUI queue is unavailable' };
      }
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
      return { ...this.view(id), error: 'ComfyUI execution failed' };
    }
    if (this.view(id).task.status === 'queued') this.render.updateTaskStatus(id, 'running');
    for (const output of outputImages(history)) {
      if (this.render.findResultByOutputKey(id, output.key)) continue;
      try {
        const downloaded = await this.options.comfyClient.getView(output.filename, output.subfolder, output.type);
        const stored = await this.options.contentStore.put(downloaded.bytes, output.filename, downloaded.mimeType);
        const asset = this.assets.findBySha256(stored.sha256) ?? this.assets.create({ kind: 'generated', source: `comfyui:${job.externalJobId}`, sha256: stored.sha256, mime: stored.mime, extension: stored.extension, byteSize: stored.byteSize, width: stored.width, height: stored.height, storageKey: stored.storageKey, metadataStatus: 'parsed' });
        this.render.createResult({ taskId: id, comfyJobId: job.id, assetId: asset.id, outputKey: output.key, idempotencyKey: `${job.id}:${output.key}`, status: 'succeeded', snapshot: { output, assetId: asset.id } });
      } catch (error) {
        this.render.updateComfyJobStatus(job.id, 'failed');
        this.render.updateTaskStatus(id, 'failed');
        return { ...this.view(id), error: error instanceof Error ? error.message : 'Output download failed' };
      }
    }
    this.render.updateComfyJobStatus(job.id, 'succeeded');
    this.render.updateTaskStatus(id, 'succeeded');
    return this.view(id);
  }

  public get taskRepository(): RenderTasksRepository { return this.render; }
}
