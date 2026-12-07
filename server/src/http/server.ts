import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { ContentAddressedStore, ContentAddressedStoreError } from '../assets/contentAddressedStore.js';
import type { SqliteDatabase } from '../db/database.js';
import { AssetsRepository, type AssetKind } from '../db/repositories/assetsRepository.js';
import { BuiltinRecordsRepository } from '../db/repositories/builtinRecordsRepository.js';
import { assetSummary, WardrobeService, WardrobeServiceError } from '../wardrobe/wardrobeService.js';
import { CategoryRepository, CategoryRepositoryError } from '../wardrobe/categoryRepository.js';
import { ComfyClient } from '../render/comfyClient.js';
import { ComfySerialQueue } from '../render/comfyQueue.js';
import { RenderService, RenderServiceError } from '../render/renderService.js';
import { OutfitService, OutfitServiceError } from '../outfit/outfitService.js';
import { CatalogRepository, CatalogStoreError } from '../catalog/catalogStore.js';
import { createAtelierRouters } from './atelierRoutes.js';
import {
  decodePathPart,
  httpError,
  isHttpError,
  isRecord,
  readJsonBody,
  sendJson,
  type HttpError,
  type SubRouter,
} from './httpUtils.js';

const MAX_DECODED_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_DECODED_IMAGE_BYTES + 128 * 1024;
const VALID_ASSET_KINDS = new Set<AssetKind>(['wardrobe', 'reference', 'generated']);

type BusinessServerOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  catalog?: CatalogRepository;
  comfyClient?: ComfyClient;
};

export function createBusinessServer({ database, contentStore, catalog, comfyClient }: BusinessServerOptions): Server {
  const assets = new AssetsRepository(database);
  const builtins = new BuiltinRecordsRepository(database);
  const wardrobe = new WardrobeService(database);
  const categories = new CategoryRepository(database);
  const outfits = new OutfitService(database);
  const comfyQueue = new ComfySerialQueue();
  let cachedEndpoint: string | undefined;
  let cachedDynamicClient: ComfyClient | undefined;
  const getComfyClient = (): ComfyClient | undefined => {
    try {
      const row = database
        .prepare("SELECT value_json FROM app_settings WHERE key = 'comfyEndpoint'")
        .get() as { value_json: string } | undefined;
      if (row) {
        const parsed = JSON.parse(row.value_json);
        if (typeof parsed === 'string') {
          const endpoint = parsed.trim();
          if (endpoint) {
            if (comfyClient && endpoint.replace(/\/+$/, '') === comfyClient.getBaseUrl()) {
              return comfyClient;
            }
            if (endpoint !== cachedEndpoint || !cachedDynamicClient) {
              cachedDynamicClient = new ComfyClient({ baseUrl: endpoint });
              cachedEndpoint = endpoint;
            }
            return cachedDynamicClient;
          }
        }
      }
    } catch {
      // ignore invalid setting and fall back to startup comfyClient
    }
    return comfyClient;
  };
  const render = new RenderService({ database, contentStore, getComfyClient, comfyQueue });
  const extraRouters = createAtelierRouters({
    database,
    contentStore,
    catalog,
    getComfyClient,
    comfyQueue,
  });

  return createServer(async (request, response) => {
    try {
      await route(request, response, assets, builtins, wardrobe, categories, outfits, contentStore, catalog, render, getComfyClient, extraRouters);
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
  categories: CategoryRepository,
  outfits: OutfitService,
  contentStore: ContentAddressedStore,
  catalog: CatalogRepository | undefined,
  render: RenderService,
  getComfyClient: () => ComfyClient | undefined,
  extraRouters: SubRouter[],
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

  if (method === 'POST' && path === '/api/assets') {
    await handleAssetUpload(request, response, url, assets, contentStore);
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

  if (method === 'GET' && path === '/api/wardrobe/categories') {
    sendJson(response, 200, { data: categories.list() });
    return;
  }
  if (method === 'POST' && path === '/api/wardrobe/categories') {
    const body = await readJsonBody(request);
    if (!isRecord(body)) throw httpError(422, 'CATEGORY_VALIDATION_ERROR', 'Request body must be an object');
    const created = categories.create(body.name);
    sendJson(response, 201, { data: created });
    return;
  }
  const categoryMatch = /^\/api\/wardrobe\/categories\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && categoryMatch) {
    categories.delete(decodePathPart(categoryMatch[1]));
    response.writeHead(204);
    response.end();
    return;
  }

  if (method === 'GET' && path === '/api/wardrobe/health') {
    sendJson(response, 200, { data: wardrobe.health() });
    return;
  }

  if (method === 'GET' && path === '/api/wardrobe/items') {
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    const rawStatus = url.searchParams.get('status')?.trim();
    const status = rawStatus === 'active' || rawStatus === 'idle' || rawStatus === 'archived'
      ? rawStatus
      : undefined;
    if (rawStatus && !status) {
      throw httpError(422, 'WARDROBE_VALIDATION_ERROR', 'status must be active, idle, or archived');
    }
    const category = url.searchParams.get('category') ?? undefined;
    const season = url.searchParams.get('season') ?? undefined;
    const q = url.searchParams.get('q') ?? undefined;
    sendJson(response, 200, {
      data: wardrobe.list({ includeArchived, status, category, season, q }),
    });
    return;
  }

  const itemVersionMatch = /^\/api\/wardrobe\/items\/([^/]+)\/versions$/.exec(path);
  const itemRestoreMatch = /^\/api\/wardrobe\/items\/([^/]+)\/restore$/.exec(path);
  const itemWearMatch = /^\/api\/wardrobe\/items\/([^/]+)\/wear$/.exec(path);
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
  if (method === 'POST' && itemRestoreMatch) {
    const restored = wardrobe.restore(decodePathPart(itemRestoreMatch[1]));
    sendJson(response, 200, { data: restored });
    return;
  }
  if (method === 'POST' && itemWearMatch) {
    const updated = wardrobe.wear(decodePathPart(itemWearMatch[1]));
    sendJson(response, 200, { data: updated });
    return;
  }
  if (method === 'GET' && itemMatch) {
    const item = wardrobe.find(decodePathPart(itemMatch[1]));
    if (!item) throw httpError(404, 'WARDROBE_NOT_FOUND', 'Wardrobe item was not found');
    sendJson(response, 200, { data: item });
    return;
  }
  if (method === 'PATCH' && itemMatch) {
    const updated = wardrobe.update(decodePathPart(itemMatch[1]), await readJsonBody(request));
    sendJson(response, 200, { data: updated });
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
    const scene = url.searchParams.get('scene') ?? undefined;
    const rawTryOnStatus = url.searchParams.get('tryOnStatus')?.trim();
    const tryOnStatus = rawTryOnStatus === 'all' || rawTryOnStatus === 'tried' || rawTryOnStatus === 'untried'
      ? rawTryOnStatus
      : undefined;
    if (rawTryOnStatus && !tryOnStatus) {
      throw httpError(422, 'OUTFIT_VALIDATION_ERROR', 'tryOnStatus must be all, tried, or untried');
    }
    const q = url.searchParams.get('q') ?? undefined;
    sendJson(response, 200, { data: outfits.list({ scene, tryOnStatus, q }) });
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
  if (method === 'PATCH' && outfitMatch) {
    const updated = outfits.update(decodePathPart(outfitMatch[1]), await readJsonBody(request));
    sendJson(response, 200, { data: updated });
    return;
  }
  if (method === 'DELETE' && outfitMatch) {
    outfits.remove(decodePathPart(outfitMatch[1]));
    response.writeHead(204);
    response.end();
    return;
  }

  if (path.startsWith('/api/render/')) {
    if (method === 'GET' && path === '/api/render/queue') {
      sendJson(response, 200, { data: await render.getQueueStatus() });
      return;
    }
    if (method === 'GET' && path === '/api/render/tasks') {
      const rawLimit = Number(url.searchParams.get('limit') ?? '20');
      const rawOffset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 20;
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
      sendJson(response, 200, { data: render.listTasks(limit, offset) });
      return;
    }
    if (method === 'POST' && path === '/api/render/recipes') {
      if (!getComfyClient()) throw httpError(503, 'CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
      const body = await readJsonBody(request);
      validateRecipeBody(body);
      const recipe = render.createRecipe(body as Parameters<RenderService['createRecipe']>[0]);
      sendJson(response, 201, { data: recipe });
      return;
    }
    if (method === 'POST' && path === '/api/render/tasks') {
      if (!getComfyClient()) throw httpError(503, 'CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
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
    const cancelMatch = /^\/api\/render\/tasks\/([^/]+)\/cancel$/.exec(path);
    if (method === 'GET' && resultsMatch) {
      const view = render.view(decodePathPart(resultsMatch[1]));
      sendJson(response, 200, { data: view.results });
      return;
    }
    if (method === 'POST' && cancelMatch) {
      const view = await render.cancelTask(decodePathPart(cancelMatch[1]));
      sendJson(response, 200, { data: view });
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

  for (const handle of extraRouters) {
    if (await handle(request, response, url, path, method)) return;
  }

  throw httpError(404, 'NOT_FOUND', 'Route was not found');
}

async function handleAssetUpload(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  assets: AssetsRepository,
  contentStore: ContentAddressedStore,
): Promise<void> {
  const rawKind = (url.searchParams.get('kind') ?? 'wardrobe').trim();
  if (!VALID_ASSET_KINDS.has(rawKind as AssetKind)) {
    request.resume();
    throw httpError(422, 'INVALID_ASSET_KIND', 'kind must be wardrobe, reference, or generated');
  }
  const kind = rawKind as AssetKind;
  const source = url.searchParams.get('source')?.trim() || 'upload';

  const contentType = request.headers['content-type'] ?? '';
  const isMultipart = /^multipart\/form-data\b/i.test(contentType);

  let fileBytes: Buffer;
  let filename = 'upload';
  let declaredMime: string | undefined;

  if (isMultipart) {
    const boundary = extractMultipartBoundary(contentType);
    if (!boundary) {
      request.resume();
      throw httpError(400, 'EMPTY_INPUT', 'Multipart boundary is missing');
    }
    const rawBody = await readBinaryBody(request, MAX_MULTIPART_BYTES);
    const parsed = parseMultipartFilePart(rawBody, boundary);
    if (!parsed || parsed.bytes.byteLength === 0) {
      throw httpError(400, 'EMPTY_INPUT', 'Uploaded file is empty');
    }
    if (parsed.bytes.byteLength > MAX_DECODED_IMAGE_BYTES) {
      throw httpError(413, 'MAX_SIZE_EXCEEDED', 'Decoded image exceeds the 12 MiB limit');
    }
    fileBytes = parsed.bytes;
    filename = parsed.filename;
    declaredMime = parsed.declaredMime;
  } else {
    fileBytes = await readBinaryBody(request, MAX_DECODED_IMAGE_BYTES);
    if (fileBytes.byteLength === 0) {
      throw httpError(400, 'EMPTY_INPUT', 'Uploaded file is empty');
    }
    const normalizedMime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    declaredMime = normalizedMime && normalizedMime !== 'application/octet-stream' ? normalizedMime : undefined;
    const rawFilenameHeader = request.headers['x-filename'];
    const rawFilename = Array.isArray(rawFilenameHeader) ? rawFilenameHeader[0] : rawFilenameHeader;
    if (typeof rawFilename === 'string' && rawFilename.trim() !== '') {
      try {
        filename = decodeURIComponent(rawFilename.trim());
      } catch {
        filename = rawFilename.trim();
      }
    }
  }

  let stored;
  try {
    stored = await contentStore.put(fileBytes, filename, declaredMime);
  } catch (error) {
    if (error instanceof ContentAddressedStoreError) {
      switch (error.code) {
        case 'EMPTY_INPUT':
          throw httpError(400, 'EMPTY_INPUT', error.message);
        case 'MAX_SIZE_EXCEEDED':
          throw httpError(413, 'MAX_SIZE_EXCEEDED', error.message);
        case 'UNSUPPORTED_FORMAT':
          throw httpError(415, 'UNSUPPORTED_FORMAT', error.message);
        case 'MIME_MISMATCH':
          throw httpError(415, 'MIME_MISMATCH', error.message);
        default:
          throw httpError(503, 'ASSET_STORAGE_UNAVAILABLE', error.message);
      }
    }
    throw error;
  }

  const existing = assets.findBySha256(stored.sha256);
  if (existing) {
    sendJson(response, 201, { data: assetSummary(existing) });
    return;
  }

  try {
    const created = assets.create({
      kind,
      source,
      sha256: stored.sha256,
      mime: stored.mime,
      extension: stored.extension,
      byteSize: stored.byteSize,
      width: stored.width,
      height: stored.height,
      storageKey: stored.storageKey,
      metadataStatus: 'confirmed',
    });
    sendJson(response, 201, { data: assetSummary(created) });
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: asset_objects\.sha256/i.test(error.message)) {
      const raced = assets.findBySha256(stored.sha256);
      if (raced) {
        sendJson(response, 201, { data: assetSummary(raced) });
        return;
      }
    }
    throw error;
  }
}

async function readBinaryBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    request.resume();
    throw httpError(413, 'MAX_SIZE_EXCEEDED', 'Upload exceeds maximum allowed size');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > maxBytes) {
      request.resume();
      throw httpError(413, 'MAX_SIZE_EXCEEDED', 'Upload exceeds maximum allowed size');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

function extractMultipartBoundary(contentType: string): string | undefined {
  const match = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2])?.trim();
  return boundary || undefined;
}

function parseMultipartFilePart(
  body: Buffer,
  boundary: string,
): { bytes: Buffer; filename: string; declaredMime?: string } | undefined {
  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  let pos = body.indexOf(delimiter);
  if (pos === -1) return undefined;
  pos += delimiter.length;

  while (pos < body.byteLength) {
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) {
      break;
    }
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) {
      pos += 2;
    } else if (body[pos] === 0x0a) {
      pos += 1;
    } else {
      break;
    }

    const crlfSep = body.indexOf('\r\n\r\n', pos);
    const lfSep = body.indexOf('\n\n', pos);
    let sepIndex = -1;
    let sepLength = 0;
    if (crlfSep !== -1 && (lfSep === -1 || crlfSep < lfSep)) {
      sepIndex = crlfSep;
      sepLength = 4;
    } else if (lfSep !== -1) {
      sepIndex = lfSep;
      sepLength = 2;
    }
    if (sepIndex === -1) break;

    const headerText = body.subarray(pos, sepIndex).toString('utf8');
    const dataStart = sepIndex + sepLength;
    const nextDelim = body.indexOf(delimiter, dataStart);
    if (nextDelim === -1) break;

    let dataEnd = nextDelim;
    if (dataEnd >= dataStart + 2 && body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) {
      dataEnd -= 2;
    } else if (dataEnd >= dataStart + 1 && body[dataEnd - 1] === 0x0a) {
      dataEnd -= 1;
    }

    const headers = parseMultipartHeaders(headerText);
    const disposition = headers['content-disposition'] ?? '';
    const fieldName = extractDispositionParam(disposition, 'name');
    if (fieldName === 'file') {
      let filename = extractDispositionParam(disposition, 'filename');
      if (!filename) {
        const extFilename = extractDispositionExtendedParam(disposition, 'filename*');
        if (extFilename) filename = extFilename;
      }
      const rawCt = headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      const declaredMime = rawCt && rawCt !== 'application/octet-stream' ? rawCt : undefined;
      return {
        bytes: body.subarray(dataStart, dataEnd),
        filename: filename || 'upload',
        declaredMime,
      };
    }

    pos = nextDelim + delimiter.length;
  }

  return undefined;
}

function parseMultipartHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = value;
  }
  return headers;
}

function extractDispositionParam(disposition: string, param: string): string | undefined {
  const regex = new RegExp(`(?:^|;)\\s*${param}=(?:"([^"]*)"|([^;\\s]*))`, 'i');
  const match = regex.exec(disposition);
  const value = match?.[1] ?? match?.[2];
  return value !== undefined ? value.trim() : undefined;
}

function extractDispositionExtendedParam(disposition: string, param: string): string | undefined {
  const escaped = param.replace('*', '\\*');
  const regex = new RegExp(`(?:^|;)\\s*${escaped}=([^;]+)`, 'i');
  const match = regex.exec(disposition);
  const raw = match?.[1]?.trim();
  if (!raw) return undefined;
  const parts = raw.split("''");
  const encoded = parts.length >= 2 ? parts.slice(1).join("''") : raw;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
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
  const allowed = new Set([
    'recipeId', 'recipeVersion', 'assetId', 'wardrobeItemVersionId', 'outfitVersionId',
    'wardrobeAssetId', 'poseAssetId', 'poseVariant', 'poseMode', 'prompt', 'seed', 'idempotencyKey',
    'quality', 'outfitId', 'bindToOutfit',
  ]);
  for (const field of Object.keys(value)) if (!allowed.has(field)) throw httpError(422, 'INVALID_TASK_BODY', `Unsupported render task input: ${field}`);
  if (value.recipeId !== undefined || value.recipeVersion !== undefined) {
    if (typeof value.recipeId !== 'string' || value.recipeId.trim() === '') throw httpError(422, 'INVALID_TASK_BODY', 'recipeId is required');
    if (!Number.isInteger(value.recipeVersion) || (value.recipeVersion as number) <= 0) throw httpError(422, 'INVALID_TASK_BODY', 'recipeVersion must be a positive integer');
  }
  for (const field of ['assetId', 'wardrobeItemVersionId', 'outfitVersionId', 'wardrobeAssetId', 'poseAssetId', 'outfitId'] as const) {
    if (value[field] !== undefined && (typeof value[field] !== 'string' || (value[field] as string).trim() === '')) throw httpError(422, 'INVALID_TASK_BODY', `${field} must be a non-empty string`);
  }
  const businessReferences =
    value.poseAssetId !== undefined ||
    value.wardrobeItemVersionId !== undefined ||
    value.outfitVersionId !== undefined ||
    value.wardrobeAssetId !== undefined;
  if (businessReferences) {
    if (value.assetId === undefined) throw httpError(422, 'INVALID_TASK_BODY', 'assetId is required for the portrait reference');
    if (value.poseAssetId === undefined) throw httpError(422, 'INVALID_TASK_BODY', 'poseAssetId is required for the pose reference');
    const targetCount = [value.wardrobeItemVersionId, value.outfitVersionId, value.wardrobeAssetId].filter((v) => v !== undefined).length;
    if (targetCount !== 1) throw httpError(422, 'INVALID_TASK_BODY', 'Exactly one wardrobeItemVersionId, outfitVersionId, or wardrobeAssetId is required');
  }
  if (value.prompt !== undefined && (typeof value.prompt !== 'string' || value.prompt.length > 32_000)) throw httpError(422, 'INVALID_TASK_BODY', 'prompt must be a string of at most 32000 characters');
  if (value.seed !== undefined && (!Number.isSafeInteger(value.seed) || (value.seed as number) < 0)) throw httpError(422, 'INVALID_TASK_BODY', 'seed must be a non-negative safe integer');
  if (value.poseVariant !== undefined && value.poseVariant !== 'original' && value.poseVariant !== 'depth') throw httpError(422, 'INVALID_TASK_BODY', 'poseVariant must be original or depth');
  if (value.poseMode !== undefined && value.poseMode !== 'dwpose' && value.poseMode !== 'original') throw httpError(422, 'INVALID_TASK_BODY', 'poseMode must be dwpose or original');
  if (value.idempotencyKey !== undefined && typeof value.idempotencyKey !== 'string') throw httpError(422, 'INVALID_TASK_BODY', 'idempotencyKey must be a string');
  if (value.quality !== undefined && value.quality !== 'fast' && value.quality !== 'standard' && value.quality !== 'hd') throw httpError(422, 'INVALID_TASK_BODY', 'quality must be fast, standard, or hd');
  if (value.bindToOutfit !== undefined && typeof value.bindToOutfit !== 'boolean') throw httpError(422, 'INVALID_TASK_BODY', 'bindToOutfit must be a boolean');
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

function mapError(error: unknown): HttpError {
  if (error instanceof RenderServiceError) {
    if (error.code === 'CONFIGURATION_REQUIRED' || error.code === 'INSUFFICIENT_CREDITS') {
      return httpError(error.status, error.code, error.message);
    }
    return httpError(error.status, `RENDER_${error.code}`, error.message);
  }
  if (isHttpError(error)) return error;
  if (error instanceof OutfitServiceError) {
    switch (error.code) {
      case 'OUTFIT_NOT_FOUND': return httpError(404, 'OUTFIT_NOT_FOUND', error.message);
      case 'WARDROBE_VERSION_NOT_FOUND': return httpError(422, 'OUTFIT_WARDROBE_VERSION_NOT_FOUND', error.message);
      case 'WARDROBE_ARCHIVED': return httpError(422, 'OUTFIT_WARDROBE_ARCHIVED', error.message);
      case 'OUTFIT_CONFLICT': return httpError(409, 'OUTFIT_CONFLICT', error.message);
      case 'OUTFIT_SLOT_CONFLICT': return httpError(422, 'OUTFIT_SLOT_CONFLICT', error.message);
      case 'ASSET_NOT_FOUND': return httpError(422, 'ASSET_NOT_FOUND', error.message);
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
  if (error instanceof CategoryRepositoryError) {
    switch (error.code) {
      case 'VALIDATION_ERROR': return httpError(422, 'CATEGORY_VALIDATION_ERROR', error.message);
      case 'CATEGORY_EXISTS': return httpError(409, 'CATEGORY_EXISTS', error.message);
      case 'CATEGORY_NOT_FOUND': return httpError(404, 'CATEGORY_NOT_FOUND', error.message);
      case 'BUILTIN_CATEGORY': return httpError(422, 'BUILTIN_CATEGORY', error.message);
      case 'CATEGORY_IN_USE': return httpError(409, 'CATEGORY_IN_USE', error.message);
    }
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
