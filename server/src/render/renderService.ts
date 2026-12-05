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
import { RenderSnapshotError, RenderSnapshotResolver, type BusinessRenderSnapshot, type RenderSnapshot, type RenderSnapshotRequest } from './renderSnapshot.js';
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

export type CreateTaskRequest = RenderSnapshotRequest & {
  /** Legacy clients may send this field, but it is always rejected. */
  workflow?: unknown;
  idempotencyKey?: string;
};

export type RenderTaskView = {
  task: TaskRecord;
  job: ComfyJobRecord | null;
  results: ResultRecord[];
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

function taskFingerprint(request: CreateTaskRequest): string {
  const payload = cloneJson({
    recipeId: request.recipeId,
    recipeVersion: request.recipeVersion,
    assetId: request.assetId ?? null,
    wardrobeItemVersionId: request.wardrobeItemVersionId ?? null,
    outfitVersionId: request.outfitVersionId ?? null,
    poseAssetId: request.poseAssetId ?? null,
    prompt: request.prompt ?? null,
    seed: request.seed ?? null,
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
  private readonly businessPreparations = new Map<string, Promise<Record<string, unknown>>>();

  public constructor(private readonly options: {
    database: SqliteDatabase;
    contentStore: ContentAddressedStore;
    comfyClient: ComfyClient;
  }) {
    this.render = new RenderTasksRepository(options.database);
    this.assets = new AssetsRepository(options.database);
    this.snapshots = new RenderSnapshotResolver(options.database);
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

  private async prepareBusinessWorkflow(snapshot: BusinessRenderSnapshot, fingerprint: string): Promise<Record<string, unknown>> {
    const sources = [snapshot.portrait, snapshot.wardrobeAsset, snapshot.pose] as const;
    const validationFilenames = snapshot.poseVariant === 'depth' ? ['', '', '', ''] : ['', '', ''];
    rewriteLoadImageNodes(snapshot.recipe.recipe, validationFilenames, snapshot.poseVariant);
    const filenames: string[] = [];
    for (const [position, source] of sources.entries()) {
      const extension = /^(png|jpg|jpeg|webp)$/i.test(source.record.extension) ? source.record.extension.toLowerCase().replace('jpeg', 'jpg') : 'png';
      const filename = `business-${fingerprint.slice(0, 24)}-${position}.${extension}`;
      const bytes = await this.options.contentStore.read(source.record.storageKey);
      const uploaded = await this.options.comfyClient.uploadImage(bytes, filename);
      filenames.push(uploaded.name);
    }
    return rewriteLoadImageNodes(snapshot.recipe.recipe, filenames, snapshot.poseVariant);
  }

  private async prepareBusinessWorkflowOnce(key: string, snapshot: BusinessRenderSnapshot, fingerprint: string): Promise<Record<string, unknown>> {
    const existing = this.businessPreparations.get(key);
    if (existing) return existing;
    const preparation = this.prepareBusinessWorkflow(snapshot, fingerprint);
    this.businessPreparations.set(key, preparation);
    try {
      return await preparation;
    } finally {
      this.businessPreparations.delete(key);
    }
  }

  public async createTask(input: CreateTaskRequest, idempotencyKey?: string): Promise<RenderTaskView> {
    if (!isObject(input) || typeof input.recipeId !== 'string') {
      throw new RenderServiceError('VALIDATION_ERROR', 'recipeId is required');
    }
    if (Object.hasOwn(input, 'workflow')) {
      throw new RenderServiceError('UNTRUSTED_WORKFLOW', 'Client workflow input is not accepted; use persisted recipe and business references', 422);
    }
    const allowedFields = new Set(['recipeId', 'recipeVersion', 'assetId', 'wardrobeItemVersionId', 'outfitVersionId', 'poseAssetId', 'poseVariant', 'prompt', 'seed', 'idempotencyKey']);
    for (const field of Object.keys(input)) {
      if (!allowedFields.has(field)) throw new RenderServiceError('UNSUPPORTED_INPUT', `Unsupported render task input: ${field}`, 422);
    }
    if (input.idempotencyKey !== undefined && typeof input.idempotencyKey !== 'string') {
      throw new RenderServiceError('VALIDATION_ERROR', 'idempotencyKey must be a string');
    }
    const requestKey = idempotencyKey ?? input.idempotencyKey;
    if (!requestKey || requestKey.trim() === '') {
      throw new RenderServiceError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required', 400);
    }

    const business = input.poseAssetId !== undefined || input.wardrobeItemVersionId !== undefined || input.outfitVersionId !== undefined;
    let persisted: RenderSnapshot;
    try {
      const request = {
        recipeId: input.recipeId,
        recipeVersion: input.recipeVersion,
        ...(input.assetId === undefined ? {} : { assetId: input.assetId }),
        ...(input.wardrobeItemVersionId === undefined ? {} : { wardrobeItemVersionId: input.wardrobeItemVersionId }),
        ...(input.outfitVersionId === undefined ? {} : { outfitVersionId: input.outfitVersionId }),
        ...(input.poseAssetId === undefined ? {} : { poseAssetId: input.poseAssetId }),
        ...(input.poseVariant === undefined ? {} : { poseVariant: input.poseVariant }),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        ...(input.seed === undefined ? {} : { seed: input.seed }),
      } satisfies RenderSnapshotRequest;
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

    const recipeGraph = persisted.recipe.recipe;
    if (!isObject(recipeGraph)) {
      throw new RenderServiceError('RECIPE_GRAPH_INVALID', 'Persisted recipe graph must be an object', 422);
    }
    const fingerprint = taskFingerprint(input);
    const snapshot = sanitizePublic(cloneJson({
      recipeId: persisted.recipe.id,
      recipeVersion: persisted.recipe.version,
      persisted,
      requestFingerprint: fingerprint,
    }));
    const existing = this.render.findTaskByIdempotencyKey(requestKey);
    if (existing) {
      if (JSON.stringify(existing.snapshot) !== JSON.stringify(snapshot)) {
        throw new RenderServiceError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different payload', 409);
      }
      return { ...this.view(existing.id), reused: true };
    }

    let workflow: Record<string, unknown>;
    if (business) {
      workflow = await this.prepareBusinessWorkflowOnce(requestKey, persisted as BusinessRenderSnapshot, fingerprint);
    } else {
      workflow = cloneJson(recipeGraph);
    }
    let created: ReturnType<RenderTasksRepository['createTaskWithComfyJob']>;
    try {
      created = this.render.createTaskWithComfyJob({
        task: { kind: 'render', status: 'pending', snapshot, idempotencyKey: requestKey },
        job: {
          externalJobId: null,
          status: 'pending',
          workflow,
          snapshot: { recipeId: persisted.recipe.id, recipeVersion: persisted.recipe.version, requestFingerprint: fingerprint },
        },
      });
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed: tasks\.idempotency_key/i.test(error.message)) {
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
    if (created.reused) return this.view(task.id);
    try {
      const submitted = await this.options.comfyClient.submitPrompt(workflow);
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
        return { ...this.view(task.id), outcome: 'unknown_submission', error: error.message };
      }
      if (error instanceof ComfyClientError && (error.code === 'temporary' || error.code === 'unavailable')) {
        return { ...this.view(task.id), outcome: 'temporary', error: error.message };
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
    const job = this.render.listComfyJobs(id)[0] ?? null;
    return { task: sanitizePublic(task), job: job ? sanitizePublic(job) : null, results: sanitizePublic(this.render.listResults(id)) };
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
    if (job.status === 'succeeded' || job.status === 'failed') return current;
    let history: ComfyHistoryEntry | undefined;
    try {
      history = await this.options.comfyClient.getHistory(job.externalJobId);
    } catch (error) {
      if (!(error instanceof ComfyClientError)) throw error;
      return { ...this.view(id), waiting: true, retryable: true, outcome: 'temporary', errorCode: 'temporary', error: error.message };
    }
    if (!history) {
      try {
        const queue = await this.options.comfyClient.getQueue();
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
    const status = history.status?.status_str?.toLowerCase();
    if (history.status?.completed !== true && status !== 'success' && status !== 'error' && status !== 'failed') {
      this.render.updateComfyJobStatus(job.id, 'running');
      this.render.updateTaskStatus(id, 'running');
      return this.view(id);
    }
    if (status === 'error' || status === 'failed') {
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(id, 'failed');
      return { ...this.view(id), outcome: 'terminal_failure', errorCode: 'terminal_failure', error: 'ComfyUI execution failed' };
    }
    const outputs = outputImages(history);
    if (outputs.length === 0) {
      this.render.updateComfyJobStatus(job.id, 'failed');
      this.render.updateTaskStatus(id, 'failed');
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
        const downloaded = await this.options.comfyClient.getView(output.filename, output.subfolder, output.type);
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
    this.render.updateComfyJobStatus(job.id, 'succeeded');
    this.render.updateTaskStatus(id, 'succeeded');
    return this.view(id);
  }

  public get taskRepository(): RenderTasksRepository { return this.render; }
}
