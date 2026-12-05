import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { ContentAddressedStore, ContentAddressedStoreError } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { BuiltinRecordsRepository } from '../db/repositories/builtinRecordsRepository.js';
import { assetSummary, WardrobeService, WardrobeServiceError } from '../wardrobe/wardrobeService.js';
import { ComfyClient } from '../render/comfyClient.js';
import { RenderService, RenderServiceError } from '../render/renderService.js';
import { OutfitService, OutfitServiceError } from '../outfit/outfitService.js';
import { CatalogRepository, CatalogStoreError } from '../catalog/catalogStore.js';

const MAX_JSON_BYTES = 1024 * 1024;

type BusinessServerOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  catalog?: CatalogRepository;
  comfyClient?: ComfyClient;
};

type HttpError = {
  status: number;
  code: string;
  message: string;
};

export function createBusinessServer({ database, contentStore, catalog, comfyClient }: BusinessServerOptions): Server {
  const assets = new AssetsRepository(database);
  const builtins = new BuiltinRecordsRepository(database);
  const wardrobe = new WardrobeService(database);
  const outfits = new OutfitService(database);
  const render = comfyClient ? new RenderService({ database, contentStore, comfyClient }) : undefined;

  return createServer(async (request, response) => {
    try {
      await route(request, response, assets, builtins, wardrobe, outfits, contentStore, catalog, render);
    } catch (error) {
      const mapped = mapError(error);
      sendJson(response, mapped.status, { error: { code: mapped.code, message: mapped.message } });
    }
  });
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  assets: AssetsRepository,
  builtins: BuiltinRecordsRepository,
  wardrobe: WardrobeService,
  outfits: OutfitService,
  contentStore: ContentAddressedStore,
  catalog: CatalogRepository | undefined,
  render: RenderService | undefined,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'GET' && path === '/healthz') {
    sendJson(response, 200, { data: { status: 'ok' } });
    return;
  }

  if (method === 'GET' && path === '/api/assets') {
    sendJson(response, 200, { data: assets.list().map((asset) => assetSummary(asset)) });
    return;
  }

  if (method === 'GET' && path === '/api/catalog/manifest') {
    if (!catalog) throw httpError(503, 'CATALOG_UNAVAILABLE', 'Catalog is not configured');
    sendJson(response, 200, { data: await catalog.manifest() });
    return;
  }

  const catalogFileMatch = /^\/api\/catalog\/(.+)$/.exec(path);
  if (method === 'GET' && catalogFileMatch) {
    if (!catalog) throw httpError(503, 'CATALOG_UNAVAILABLE', 'Catalog is not configured');
    const relativePath = decodePathPart(catalogFileMatch[1]);
    const bytes = await catalog.read(relativePath);
    response.writeHead(200, {
      'Content-Type': relativePath.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream',
      'Content-Length': bytes.byteLength,
    });
    response.end(bytes);
    return;
  }

  const assetMatch = /^\/api\/assets\/([^/]+)$/.exec(path);
  const assetContentMatch = /^\/api\/assets\/([^/]+)\/content$/.exec(path);
  if (method === 'GET' && assetContentMatch) {
    await serveAssetContent(decodePathPart(assetContentMatch[1]), response, assets, contentStore);
    return;
  }
  if (method === 'GET' && assetMatch) {
    const asset = assets.findById(decodePathPart(assetMatch[1]));
    if (!asset) throw httpError(404, 'ASSET_NOT_FOUND', 'Asset was not found');
    sendJson(response, 200, { data: assetSummary(asset) });
    return;
  }

  if (method === 'GET' && path === '/api/wardrobe/items') {
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    sendJson(response, 200, { data: wardrobe.list(includeArchived) });
    return;
  }

  const itemVersionMatch = /^\/api\/wardrobe\/items\/([^/]+)\/versions$/.exec(path);
  const itemMatch = /^\/api\/wardrobe\/items\/([^/]+)$/.exec(path);
  if (method === 'POST' && path === '/api/wardrobe/items') {
    const created = wardrobe.create(await readJsonBody(request));
    sendJson(response, 201, { data: created });
    return;
  }
  if (method === 'POST' && itemVersionMatch) {
    const updated = wardrobe.createVersion(decodePathPart(itemVersionMatch[1]), await readJsonBody(request));
    sendJson(response, 201, { data: updated });
    return;
  }
  if (method === 'GET' && itemMatch) {
    const item = wardrobe.find(decodePathPart(itemMatch[1]));
    if (!item) throw httpError(404, 'WARDROBE_NOT_FOUND', 'Wardrobe item was not found');
    sendJson(response, 200, { data: item });
    return;
  }
  if (method === 'DELETE' && itemMatch) {
    wardrobe.archive(decodePathPart(itemMatch[1]));
    response.writeHead(204);
    response.end();
    return;
  }

  const metadataMatch = /^\/api\/metadata\/(pose|action)$/.exec(path);
  if (method === 'GET' && metadataMatch) {
    sendJson(response, 200, { data: builtins.list(metadataMatch[1] as 'pose' | 'action') });
    return;
  }

  const outfitVersionMatch = /^\/api\/outfits\/([^/]+)\/versions$/.exec(path);
  const outfitMatch = /^\/api\/outfits\/([^/]+)$/.exec(path);
  if (method === 'GET' && path === '/api/outfits') {
    sendJson(response, 200, { data: outfits.list() });
    return;
  }
  if (method === 'POST' && path === '/api/outfits') {
    const created = outfits.create(await readJsonBody(request));
    sendJson(response, 201, { data: created });
    return;
  }
  if (method === 'GET' && outfitVersionMatch) {
    sendJson(response, 200, { data: outfits.listVersions(decodePathPart(outfitVersionMatch[1])) });
    return;
  }
  if (method === 'POST' && outfitVersionMatch) {
    const created = outfits.createVersion(decodePathPart(outfitVersionMatch[1]), await readJsonBody(request));
    sendJson(response, 201, { data: created });
    return;
  }
  if (method === 'GET' && outfitMatch) {
    const outfit = outfits.find(decodePathPart(outfitMatch[1]));
    if (!outfit) throw httpError(404, 'OUTFIT_NOT_FOUND', 'Outfit was not found');
    sendJson(response, 200, { data: outfit });
    return;
  }

  if (path.startsWith('/api/render/')) {
    if (!render) throw httpError(503, 'CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
    if (method === 'POST' && path === '/api/render/recipes') {
      const body = await readJsonBody(request);
      validateRecipeBody(body);
      const recipe = render.createRecipe(body as Parameters<RenderService['createRecipe']>[0]);
      sendJson(response, 201, { data: recipe });
      return;
    }
    if (method === 'POST' && path === '/api/render/tasks') {
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string' || key.trim() === '') throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
      const body = await readJsonBody(request);
      validateTaskBody(body);
      const task = await render.createTask(body as Parameters<RenderService['createTask']>[0], key);
      const status = task.outcome === 'unknown_submission' ? 202 : task.outcome === 'temporary' ? 503 : 201;
      sendJson(response, status, { data: task, ...(task.error ? { error: { code: `RENDER_${task.outcome?.toUpperCase() ?? 'TEMPORARY'}`, message: task.error } } : {}) });
      return;
    }
    const taskMatch = /^\/api\/render\/tasks\/([^/]+)$/.exec(path);
    const resultsMatch = /^\/api\/render\/tasks\/([^/]+)\/results$/.exec(path);
    const reconcileMatch = /^\/api\/render\/tasks\/([^/]+)\/reconcile$/.exec(path);
    if (method === 'GET' && resultsMatch) {
      const view = render.view(decodePathPart(resultsMatch[1]));
      sendJson(response, 200, { data: view.results });
      return;
    }
    if (method === 'POST' && reconcileMatch) {
      const recovery = await readOptionalRecovery(request, url);
      const view = await render.reconcileTask(decodePathPart(reconcileMatch[1]), recovery);
      const status = view.errorCode === 'unknown_submission' ? 409 : view.errorCode === 'terminal_failure' ? 422 : view.retryable ? 503 : 200;
      if (view.error) {
        sendJson(response, status, { data: view, error: { code: `RENDER_${(view.errorCode ?? view.outcome ?? 'temporary').toUpperCase()}`, message: view.error } });
      } else {
        sendJson(response, status, { data: view });
      }
      return;
    }
    if (method === 'GET' && taskMatch) {
      sendJson(response, 200, { data: render.view(decodePathPart(taskMatch[1])) });
      return;
    }
  }

  throw httpError(404, 'NOT_FOUND', 'Route was not found');
}

async function serveAssetContent(
  id: string,
  response: ServerResponse,
  assets: AssetsRepository,
  contentStore: ContentAddressedStore,
): Promise<void> {
  const asset = assets.findById(id);
  if (!asset) throw httpError(404, 'ASSET_NOT_FOUND', 'Asset was not found');
  let resolved: string;
  try {
    resolved = await contentStore.resolve(asset.storageKey);
  } catch (error) {
    if (error instanceof ContentAddressedStoreError && error.code === 'NOT_FOUND') {
      throw httpError(404, 'ASSET_CONTENT_NOT_FOUND', 'Asset content was not found');
    }
    throw httpError(503, 'ASSET_CONTENT_UNAVAILABLE', 'Asset content is unavailable');
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch {
    throw httpError(503, 'ASSET_CONTENT_UNAVAILABLE', 'Asset content is unavailable');
  }
  response.writeHead(200, { 'Content-Type': asset.mime, 'Content-Length': bytes.byteLength });
  response.end(bytes);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateRecipeBody(value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw httpError(422, 'INVALID_RECIPE_BODY', 'Recipe body must be an object');
  if (typeof value.name !== 'string' || value.name.trim() === '') throw httpError(422, 'INVALID_RECIPE_BODY', 'Recipe name is required');
  if (!Object.hasOwn(value, 'recipe')) throw httpError(422, 'INVALID_RECIPE_BODY', 'Recipe value is required');
  if (value.inputs !== undefined && !Array.isArray(value.inputs)) throw httpError(422, 'INVALID_RECIPE_BODY', 'inputs must be an array');
}

function validateTaskBody(value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw httpError(422, 'INVALID_TASK_BODY', 'Task body must be an object');
  if (Object.hasOwn(value, 'workflow')) throw httpError(422, 'RENDER_UNTRUSTED_WORKFLOW', 'Client workflow input is not accepted');
  if (Object.hasOwn(value, 'inputs')) throw httpError(422, 'RENDER_UNSUPPORTED_INPUT', 'Task inputs must use persisted business references');
  const allowed = new Set(['recipeId', 'recipeVersion', 'assetId', 'wardrobeItemVersionId', 'outfitVersionId', 'poseAssetId', 'poseVariant', 'prompt', 'seed', 'idempotencyKey']);
  for (const field of Object.keys(value)) if (!allowed.has(field)) throw httpError(422, 'INVALID_TASK_BODY', `Unsupported render task input: ${field}`);
  if (typeof value.recipeId !== 'string' || value.recipeId.trim() === '') throw httpError(422, 'INVALID_TASK_BODY', 'recipeId is required');
  if (!Number.isInteger(value.recipeVersion) || (value.recipeVersion as number) <= 0) throw httpError(422, 'INVALID_TASK_BODY', 'recipeVersion must be a positive integer');
  for (const field of ['assetId', 'wardrobeItemVersionId', 'outfitVersionId', 'poseAssetId'] as const) {
    if (value[field] !== undefined && (typeof value[field] !== 'string' || (value[field] as string).trim() === '')) throw httpError(422, 'INVALID_TASK_BODY', `${field} must be a non-empty string`);
  }
  const businessReferences = value.poseAssetId !== undefined || value.wardrobeItemVersionId !== undefined || value.outfitVersionId !== undefined;
  if (businessReferences) {
    if (value.assetId === undefined) throw httpError(422, 'INVALID_TASK_BODY', 'assetId is required for the portrait reference');
    if (value.poseAssetId === undefined) throw httpError(422, 'INVALID_TASK_BODY', 'poseAssetId is required for the pose reference');
    if ((value.wardrobeItemVersionId === undefined) === (value.outfitVersionId === undefined)) throw httpError(422, 'INVALID_TASK_BODY', 'Exactly one wardrobeItemVersionId or outfitVersionId is required');
  }
  if (value.prompt !== undefined && (typeof value.prompt !== 'string' || value.prompt.length > 32_000)) throw httpError(422, 'INVALID_TASK_BODY', 'prompt must be a string of at most 32000 characters');
  if (value.seed !== undefined && (!Number.isSafeInteger(value.seed) || (value.seed as number) < 0)) throw httpError(422, 'INVALID_TASK_BODY', 'seed must be a non-negative safe integer');
  if (value.poseVariant !== undefined && value.poseVariant !== 'original' && value.poseVariant !== 'depth') throw httpError(422, 'INVALID_TASK_BODY', 'poseVariant must be original or depth');
  if (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== 'string') throw httpError(422, 'INVALID_TASK_BODY', 'idempotencyKey must be a string');
}

async function readOptionalRecovery(request: IncomingMessage, url: URL): Promise<{ promptId?: string; clientId?: string } | undefined> {
  let recovery: unknown;
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > 0) recovery = await readJsonBody(request);
  else if (url.searchParams.has('promptId') || url.searchParams.has('clientId')) recovery = { promptId: url.searchParams.get('promptId') ?? undefined, clientId: url.searchParams.get('clientId') ?? undefined };
  if (recovery === undefined) return undefined;
  if (!isRecord(recovery) || (recovery.promptId !== undefined && typeof recovery.promptId !== 'string') || (recovery.clientId !== undefined && typeof recovery.clientId !== 'string')) {
    throw httpError(422, 'INVALID_RECONCILE_BODY', 'promptId and clientId must be strings');
  }
  return { ...(typeof recovery.promptId === 'string' ? { promptId: recovery.promptId } : {}), ...(typeof recovery.clientId === 'string' ? { clientId: recovery.clientId } : {}) };
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BYTES) {
    request.resume();
    throw httpError(413, 'BODY_TOO_LARGE', 'Request body exceeds the 1 MiB limit');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_JSON_BYTES) {
      throw httpError(413, 'BODY_TOO_LARGE', 'Request body exceeds the 1 MiB limit');
    }
    chunks.push(buffer);
  }
  if (size === 0) throw httpError(400, 'INVALID_JSON', 'Request body must contain JSON');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'INVALID_JSON', 'Request body contains malformed JSON');
  }
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw httpError(400, 'INVALID_PATH', 'Path contains an invalid identifier');
  }
}

function httpError(status: number, code: string, message: string): HttpError {
  return { status, code, message };
}

function mapError(error: unknown): HttpError {
  if (isHttpError(error)) return error;
  if (error instanceof OutfitServiceError) {
    switch (error.code) {
      case 'OUTFIT_NOT_FOUND': return httpError(404, 'OUTFIT_NOT_FOUND', error.message);
      case 'WARDROBE_VERSION_NOT_FOUND': return httpError(422, 'OUTFIT_WARDROBE_VERSION_NOT_FOUND', error.message);
      case 'WARDROBE_ARCHIVED': return httpError(422, 'OUTFIT_WARDROBE_ARCHIVED', error.message);
      case 'OUTFIT_CONFLICT': return httpError(409, 'OUTFIT_CONFLICT', error.message);
      case 'VALIDATION_ERROR': return httpError(422, 'OUTFIT_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof CatalogStoreError) {
    switch (error.code) {
      case 'INVALID_PATH':
      case 'PATH_ESCAPE': return httpError(400, 'INVALID_PATH', error.message);
      case 'NOT_FOUND': return httpError(404, 'CATALOG_NOT_FOUND', error.message);
      case 'INVALID_MANIFEST':
      case 'STORAGE_IO_ERROR': return httpError(503, 'CATALOG_UNAVAILABLE', error.message);
    }
  }
  if (error instanceof RenderServiceError) {
    return httpError(error.status, `RENDER_${error.code}`, error.message);
  }
  if (error instanceof WardrobeServiceError) {
    switch (error.code) {
      case 'ITEM_NOT_FOUND': return httpError(404, 'WARDROBE_NOT_FOUND', error.message);
      case 'ASSET_NOT_FOUND': return httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'ITEM_CONFLICT': return httpError(409, 'WARDROBE_CONFLICT', error.message);
      case 'VALIDATION_ERROR': return httpError(422, 'WARDROBE_VALIDATION_ERROR', error.message);
      case 'INVALID_SNAPSHOT':
      case 'DATA_UNAVAILABLE': return httpError(503, 'WARDROBE_DATA_UNAVAILABLE', 'Wardrobe data is unavailable');
    }
  }
  return httpError(500, 'INTERNAL_ERROR', 'Internal server error');
}

function isHttpError(value: unknown): value is HttpError {
  return typeof value === 'object' && value !== null && 'status' in value && 'code' in value && 'message' in value;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
  response.end(payload);
}
