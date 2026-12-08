import type { IncomingMessage } from 'node:http';
import { AvatarGeneratorError, AvatarGeneratorService } from '../avatar/avatarGeneratorService.js';
import { CalendarService, CalendarServiceError } from '../calendar/calendarService.js';
import { CreditsService } from '../credits/creditsService.js';
import { InspirationService, InspirationServiceError } from '../inspiration/inspirationService.js';
import { OutfitSynthesizerError, OutfitSynthesizerService } from '../outfit/outfitSynthesizer.js';
import { RecommendationService, RecommendationServiceError } from '../recommend/recommendationService.js';
import { ReferencesService, ReferencesServiceError } from '../references/referencesService.js';
import { SettingsService, SettingsServiceError } from '../settings/settingsService.js';
import { SmartImportService, SmartImportServiceError } from '../wardrobe/smartImportService.js';
import { WeatherService } from '../weather/weatherService.js';
import {
  decodePathPart,
  httpError,
  MAX_JSON_BYTES,
  readJsonBody,
  sendJson,
  type SubRouter,
  type SubRouterContext,
} from './httpUtils.js';

function extractClientIp(request: IncomingMessage): string | undefined {
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    return forwarded.split(',')[0]?.trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0]?.split(',')[0]?.trim();
  }
  const realIp = request.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim() !== '') {
    return realIp.trim();
  }
  return request.socket?.remoteAddress;
}

async function readOptionalJsonBody(request: IncomingMessage): Promise<unknown> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength === 0) {
    return undefined;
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
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'INVALID_JSON', 'Request body contains malformed JSON');
  }
}

function mapAtelierError(error: unknown): never {
  if (error instanceof InspirationServiceError) {
    switch (error.code) {
      case 'INSPIRATION_NOT_FOUND':
        throw httpError(404, 'INSPIRATION_NOT_FOUND', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'REFERENCE_NOT_FOUND':
        throw httpError(422, 'INSPIRATION_REFERENCE_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'INSPIRATION_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof CalendarServiceError) {
    switch (error.code) {
      case 'CALENDAR_NOT_FOUND':
        throw httpError(404, 'CALENDAR_NOT_FOUND', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'REFERENCE_NOT_FOUND':
        throw httpError(422, 'CALENDAR_REFERENCE_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'CALENDAR_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof ReferencesServiceError) {
    switch (error.code) {
      case 'REFERENCE_NOT_FOUND':
        throw httpError(404, 'REFERENCE_NOT_FOUND', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'REFERENCE_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof SettingsServiceError) {
    throw httpError(422, 'SETTINGS_VALIDATION_ERROR', error.message);
  }
  if (error instanceof SmartImportServiceError) {
    switch (error.code) {
      case 'SESSION_NOT_FOUND':
        throw httpError(404, 'IMPORT_SESSION_NOT_FOUND', error.message);
      case 'ITEM_NOT_FOUND':
        throw httpError(404, 'WARDROBE_NOT_FOUND', error.message);
      case 'JOB_NOT_FOUND':
        throw httpError(404, 'STANDARDIZE_JOB_NOT_FOUND', error.message);
      case 'CONFIGURATION_REQUIRED':
        throw httpError(503, 'CONFIGURATION_REQUIRED', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'IMPORT_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof OutfitSynthesizerError) {
    switch (error.code) {
      case 'OUTFIT_NOT_FOUND':
        throw httpError(404, 'OUTFIT_NOT_FOUND', error.message);
      case 'JOB_NOT_FOUND':
        throw httpError(404, 'SYNTHESIZE_JOB_NOT_FOUND', error.message);
      case 'CONFIGURATION_REQUIRED':
        throw httpError(503, 'CONFIGURATION_REQUIRED', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'SYNTHESIZE_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof AvatarGeneratorError) {
    switch (error.code) {
      case 'JOB_NOT_FOUND':
        throw httpError(404, 'AVATAR_JOB_NOT_FOUND', error.message);
      case 'CONFIGURATION_REQUIRED':
        throw httpError(503, 'CONFIGURATION_REQUIRED', error.message);
      case 'ASSET_NOT_FOUND':
        throw httpError(422, 'ASSET_NOT_FOUND', error.message);
      case 'VALIDATION_ERROR':
        throw httpError(422, 'AVATAR_VALIDATION_ERROR', error.message);
    }
  }
  if (error instanceof RecommendationServiceError) {
    throw httpError(422, 'RECOMMENDATION_VALIDATION_ERROR', error.message);
  }
  throw error;
}

export function createAtelierRouters(ctx: SubRouterContext): SubRouter[] {
  const inspirations = new InspirationService(ctx.database);
  const calendar = new CalendarService(ctx.database);
  const references = new ReferencesService(ctx.database);
  const settings = new SettingsService(ctx.database);
  const credits = new CreditsService(ctx.database);
  const smartImport = new SmartImportService({
    database: ctx.database,
    contentStore: ctx.contentStore,
    getComfyClient: ctx.getComfyClient,
    comfyQueue: ctx.comfyQueue,
  });
  const outfitSynth = new OutfitSynthesizerService({
    database: ctx.database,
    contentStore: ctx.contentStore,
    getComfyClient: ctx.getComfyClient,
    comfyQueue: ctx.comfyQueue,
  });
  const avatarGen = new AvatarGeneratorService({
    database: ctx.database,
    contentStore: ctx.contentStore,
    catalog: ctx.catalog,
    getComfyClient: ctx.getComfyClient,
    comfyQueue: ctx.comfyQueue,
  });
  const recommendations = new RecommendationService(ctx.database);
  const weather = new WeatherService();

  const router: SubRouter = async (request, response, url, path, method) => {
    try {
      // 1. Inspirations (/api/inspirations)
      if (method === 'GET' && path === '/api/inspirations') {
        const scene = url.searchParams.get('scene') ?? undefined;
        const favorite = url.searchParams.get('favorite') === 'true' ? true : undefined;
        const q = url.searchParams.get('q') ?? undefined;
        sendJson(response, 200, { data: inspirations.list({ scene, favorite, q }) });
        return true;
      }
      if (method === 'POST' && path === '/api/inspirations') {
        const created = inspirations.create(await readJsonBody(request));
        sendJson(response, 201, { data: created });
        return true;
      }
      const inspirationMatch = /^\/api\/inspirations\/([^/]+)$/.exec(path);
      if (inspirationMatch) {
        const id = decodePathPart(inspirationMatch[1]!);
        if (method === 'PATCH') {
          const updated = inspirations.update(id, await readJsonBody(request));
          sendJson(response, 200, { data: updated });
          return true;
        }
        if (method === 'DELETE') {
          inspirations.remove(id);
          response.writeHead(204);
          response.end();
          return true;
        }
      }

      // 2. Calendar (/api/calendar)
      if (method === 'GET' && path === '/api/calendar') {
        const month = url.searchParams.get('month') ?? undefined;
        sendJson(response, 200, { data: calendar.listMonth(month) });
        return true;
      }
      const calendarDateMatch = /^\/api\/calendar\/([^/]+)$/.exec(path);
      if (calendarDateMatch) {
        const date = decodePathPart(calendarDateMatch[1]!);
        if (method === 'PUT') {
          const saved = calendar.upsert(date, await readJsonBody(request));
          sendJson(response, 200, { data: saved });
          return true;
        }
        if (method === 'DELETE') {
          calendar.remove(date);
          response.writeHead(204);
          response.end();
          return true;
        }
      }

      // 3. References (/api/references)
      if (method === 'GET' && path === '/api/references') {
        const kind = url.searchParams.get('kind') ?? undefined;
        sendJson(response, 200, { data: references.list(kind) });
        return true;
      }
      if (method === 'POST' && path === '/api/references') {
        const created = references.create(await readJsonBody(request));
        sendJson(response, 201, { data: created });
        return true;
      }
      const refFavoriteMatch = /^\/api\/references\/([^/]+)\/favorite$/.exec(path);
      if (method === 'POST' && refFavoriteMatch) {
        const refKey = decodePathPart(refFavoriteMatch[1]!);
        const body = await readOptionalJsonBody(request);
        sendJson(response, 200, { data: references.toggleFavorite(refKey, body) });
        return true;
      }
      const refMatch = /^\/api\/references\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && refMatch) {
        references.remove(decodePathPart(refMatch[1]!));
        response.writeHead(204);
        response.end();
        return true;
      }

      // 4. Settings & Credits (/api/settings, /api/credits)
      if (method === 'GET' && path === '/api/settings') {
        sendJson(response, 200, { data: settings.get() });
        return true;
      }
      if (method === 'PUT' && path === '/api/settings') {
        const updated = settings.update(await readJsonBody(request));
        sendJson(response, 200, { data: updated });
        return true;
      }
      if (method === 'POST' && path === '/api/settings/test-connection') {
        const result = await settings.testConnection(await readJsonBody(request));
        sendJson(response, 200, { data: result });
        return true;
      }
      if (method === 'GET' && path === '/api/credits') {
        sendJson(response, 200, { data: credits.getOverview() });
        return true;
      }

      // 5. Smart Import & Garment Standardization (/api/wardrobe/import/*, /api/wardrobe/items/:id/standardize)
      if (method === 'POST' && path === '/api/wardrobe/import/analyze') {
        const body = await readJsonBody(request);
        const isAsync =
          typeof body === 'object' &&
          body !== null &&
          !Array.isArray(body) &&
          (body as Record<string, unknown>).async === true;
        const result = await smartImport.analyze(body);
        sendJson(response, isAsync ? 202 : 200, { data: result });
        return true;
      }
      if (method === 'POST' && path === '/api/wardrobe/import/commit') {
        const result = smartImport.commit(await readJsonBody(request));
        sendJson(response, 201, { data: result });
        return true;
      }
      if (method === 'GET' && path === '/api/wardrobe/import/sessions') {
        const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '20', 10);
        const limit = Number.isFinite(limitRaw) ? limitRaw : 20;
        sendJson(response, 200, { data: smartImport.listSessions(limit) });
        return true;
      }
      const importSessionStdMatch = /^\/api\/wardrobe\/import\/sessions\/([^/]+)\/standardize$/.exec(path);
      if (method === 'POST' && importSessionStdMatch) {
        const sessionId = decodePathPart(importSessionStdMatch[1]!);
        const body = await readOptionalJsonBody(request);
        sendJson(response, 202, { data: smartImport.startSessionStandardize(sessionId, body) });
        return true;
      }
      const importSessionMatch = /^\/api\/wardrobe\/import\/sessions\/([^/]+)$/.exec(path);
      if (method === 'GET' && importSessionMatch) {
        const sessionId = decodePathPart(importSessionMatch[1]!);
        sendJson(response, 200, { data: smartImport.getSession(sessionId) });
        return true;
      }
      if (method === 'DELETE' && importSessionMatch) {
        const sessionId = decodePathPart(importSessionMatch[1]!);
        smartImport.deleteSession(sessionId);
        response.writeHead(204);
        response.end();
        return true;
      }
      const itemStdMatch = /^\/api\/wardrobe\/items\/([^/]+)\/standardize$/.exec(path);
      if (method === 'POST' && itemStdMatch) {
        const itemId = decodePathPart(itemStdMatch[1]!);
        sendJson(response, 202, { data: smartImport.startItemStandardize(itemId) });
        return true;
      }
      const stdJobMatch = /^\/api\/wardrobe\/standardize-jobs\/([^/]+)$/.exec(path);
      if (method === 'GET' && stdJobMatch) {
        const jobId = decodePathPart(stdJobMatch[1]!);
        sendJson(response, 200, { data: smartImport.getStandardizeJob(jobId) });
        return true;
      }

      // 6. RAG Recommendations, Agent Chat, Weather & 3D Outfit Synthesis
      if (method === 'GET' && path === '/api/weather') {
        const latRaw = url.searchParams.get('lat');
        const lonRaw = url.searchParams.get('lon');
        const label = url.searchParams.get('label')?.trim() || undefined;
        const cityParam = url.searchParams.get('city')?.trim();
        const mode = url.searchParams.get('mode')?.trim();

        const hasLatLon =
          latRaw !== null &&
          lonRaw !== null &&
          latRaw.trim() !== '' &&
          lonRaw.trim() !== '';
        const latNum = hasLatLon ? Number(latRaw) : Number.NaN;
        const lonNum = hasLatLon ? Number(lonRaw) : Number.NaN;

        let data;
        if (
          Number.isFinite(latNum) &&
          Number.isFinite(lonNum) &&
          latNum >= -90 &&
          latNum <= 90 &&
          lonNum >= -180 &&
          lonNum <= 180
        ) {
          data = await weather.getWeatherByCoords(latNum, lonNum, label);
        } else if (cityParam) {
          data = await weather.getCityWeather(cityParam);
        } else if (mode === 'auto') {
          data = await weather.getAutoWeather(extractClientIp(request));
        } else {
          const savedCity = settings.get().weatherCity.trim();
          data = savedCity
            ? await weather.getCityWeather(savedCity)
            : await weather.getAutoWeather(extractClientIp(request));
        }
        sendJson(response, 200, { data });
        return true;
      }

      const outfitSynthJobMatch = /^\/api\/outfits\/synthesize-jobs\/([^/]+)$/.exec(path);
      if (method === 'GET' && outfitSynthJobMatch) {
        const jobId = decodePathPart(outfitSynthJobMatch[1]!);
        sendJson(response, 200, { data: outfitSynth.getJob(jobId) });
        return true;
      }
      const outfitSynthStartMatch = /^\/api\/outfits\/([^/]+)\/synthesize$/.exec(path);
      if (method === 'POST' && outfitSynthStartMatch) {
        const outfitId = decodePathPart(outfitSynthStartMatch[1]!);
        sendJson(response, 202, { data: outfitSynth.startOutfitSynthesize(outfitId) });
        return true;
      }

      if (method === 'POST' && path === '/api/recommendations/query') {
        const body = await readOptionalJsonBody(request);
        const results = await recommendations.query(body ?? {});
        sendJson(response, 200, { data: results });
        return true;
      }
      if (method === 'POST' && path === '/api/recommendations/chat') {
        const body = await readJsonBody(request);
        const result = await recommendations.chat(body);
        sendJson(response, 200, { data: result });
        return true;
      }

      // 7. Personalized Body Avatar Generation
      if (method === 'POST' && path === '/api/avatar/generate') {
        const body = await readOptionalJsonBody(request);
        sendJson(response, 202, { data: avatarGen.startGenerate(body ?? {}) });
        return true;
      }
      const avatarJobMatch = /^\/api\/avatar\/jobs\/([^/]+)$/.exec(path);
      if (method === 'GET' && avatarJobMatch) {
        const jobId = decodePathPart(avatarJobMatch[1]!);
        sendJson(response, 200, { data: avatarGen.getJob(jobId) });
        return true;
      }

      return false;
    } catch (error) {
      mapAtelierError(error);
    }
  };

  return [router];
}
