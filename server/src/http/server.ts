import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { ContentAddressedStore, ContentAddressedStoreError } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository } from '../db/repositories/assetsRepository.js';
import { assetSummary, WardrobeService, WardrobeServiceError } from '../wardrobe/wardrobeService.js';
import { ComfyClient } from '../render/comfyClient.js';
import { RenderService, RenderServiceError } from '../render/renderService.js';

const MAX_JSON_BYTES = 1024 * 1024;

type BusinessServerOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  comfyClient?: ComfyClient;
};

type HttpError = {
  status: number;
  code: string;
  message: string;
};

export function createBusinessServer({ database, contentStore, comfyClient }: BusinessServerOptions): Server {
  const assets = new AssetsRepository(database);
  const wardrobe = new WardrobeService(database);
  const render = comfyClient ? new RenderService({ database, contentStore, comfyClient }) : undefined;

  return createServer(async (request, response) => {
    try {
      await route(request, response, assets, wardrobe, contentStore, render);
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
  wardrobe: WardrobeService,
  contentStore: ContentAddressedStore,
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

  if (path.startsWith('/api/render/')) {
    if (!render) throw httpError(503, 'RENDER_UNAVAILABLE', 'Render service is not configured');
    if (method === 'POST' && path === '/api/render/recipes') {
      const recipe = render.createRecipe(await readJsonBody(request) as Parameters<RenderService['createRecipe']>[0]);
      sendJson(response, 201, { data: recipe });
      return;
    }
    if (method === 'POST' && path === '/api/render/tasks') {
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string' || key.trim() === '') throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
      const task = await render.createTask(await readJsonBody(request) as Parameters<RenderService['createTask']>[0], key);
      sendJson(response, 201, { data: task });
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
      const view = await render.reconcileTask(decodePathPart(reconcileMatch[1]));
      sendJson(response, 200, { data: view });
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
