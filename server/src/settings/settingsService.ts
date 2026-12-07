import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import type { UserProfile } from '../wardrobe/garmentMeta.js';

export const DEFAULT_PORTRAIT_REF = 'builtin:f71f980dde3';
export const DEFAULT_POSE_REF = 'builtin:full_single_P015_front';
export const DEFAULT_RENDER_QUALITY = 'standard' as const;
export const DEFAULT_RENDER_DISPATCH_MODE = 'background' as const;
export const DEFAULT_WEEKLY_BUDGET = 30;

export type RenderQualitySetting = 'fast' | 'standard' | 'hd';
export type RenderDispatchMode = 'foreground' | 'background';

export type AppSettingsView = {
  defaultPortraitRef: string;
  defaultPoseRef: string;
  quality: RenderQualitySetting;
  renderDispatchMode: RenderDispatchMode;
  weeklyBudget: number;
  vlmEndpoint: string;
  vlmModel: string;
  hasVlmKey: boolean;
  vlmApiKeyMasked: string;
  comfyEndpoint: string;
  weatherCity: string;
  userProfile: UserProfile;
  notifyDone: boolean;
  notifyIdle: boolean;
  advancedProviders?: unknown;
};

export type TestConnectionResult = {
  ok: boolean;
  latencyMs: number;
  info: string;
  models?: string[];
};

export type SettingsFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const ALLOWED_UPDATE_FIELDS = new Set([
  'defaultPortraitRef',
  'defaultPoseRef',
  'quality',
  'renderDispatchMode',
  'weeklyBudget',
  'vlmEndpoint',
  'vlmApiKey',
  'vlmModel',
  'comfyEndpoint',
  'weatherCity',
  'userProfile',
  'notifyDone',
  'notifyIdle',
  'advancedProviders',
]);

const VALID_GENDERS = new Set(['女', '男', '中性']);
const VALID_BODY_TYPES = new Set(['标准', '梨形', '沙漏', '苹果', 'H型', '倒三角', '偏瘦', '微胖']);
const VALID_SKIN_TONES = new Set(['冷白', '自然中性', '暖黄', '小麦']);
const VALID_THERMAL_PREFS = new Set(['偏怕冷', '正常', '偏怕热']);
const VALID_SHOULDER_WIDTHS = new Set(['窄肩', '适中', '宽肩']);
const VALID_WAIST_CURVES = new Set(['平直', '适中', '丰满曲线']);
const VALID_LEG_RATIOS = new Set(['五五分', '常规', '修长']);

function normalizeUserProfile(raw: unknown): UserProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: UserProfile = {};
  if (typeof obj.gender === 'string' && VALID_GENDERS.has(obj.gender)) {
    out.gender = obj.gender as UserProfile['gender'];
  }
  if (typeof obj.heightCm === 'number' && Number.isFinite(obj.heightCm) && obj.heightCm >= 120 && obj.heightCm <= 220) {
    out.heightCm = Math.round(obj.heightCm);
  }
  if (typeof obj.weightKg === 'number' && Number.isFinite(obj.weightKg) && obj.weightKg >= 35 && obj.weightKg <= 160) {
    out.weightKg = Math.round(obj.weightKg * 10) / 10;
  }
  if (typeof obj.bodyType === 'string' && VALID_BODY_TYPES.has(obj.bodyType)) {
    out.bodyType = obj.bodyType as UserProfile['bodyType'];
  }
  if (typeof obj.shoulderWidth === 'string' && VALID_SHOULDER_WIDTHS.has(obj.shoulderWidth)) {
    out.shoulderWidth = obj.shoulderWidth as UserProfile['shoulderWidth'];
  }
  if (typeof obj.waistCurve === 'string' && VALID_WAIST_CURVES.has(obj.waistCurve)) {
    out.waistCurve = obj.waistCurve as UserProfile['waistCurve'];
  }
  if (typeof obj.legRatio === 'string' && VALID_LEG_RATIOS.has(obj.legRatio)) {
    out.legRatio = obj.legRatio as UserProfile['legRatio'];
  }
  if (typeof obj.skinTone === 'string' && VALID_SKIN_TONES.has(obj.skinTone)) {
    out.skinTone = obj.skinTone as UserProfile['skinTone'];
  }
  if (typeof obj.thermalPref === 'string' && VALID_THERMAL_PREFS.has(obj.thermalPref)) {
    out.thermalPref = obj.thermalPref as UserProfile['thermalPref'];
  }
  if (typeof obj.avatarAssetId === 'string' && obj.avatarAssetId.trim() !== '') {
    out.avatarAssetId = obj.avatarAssetId.trim().slice(0, 120);
  } else if (obj.avatarAssetId === null) {
    out.avatarAssetId = null;
  }
  if (obj.defaultSizes && typeof obj.defaultSizes === 'object' && !Array.isArray(obj.defaultSizes)) {
    const s = obj.defaultSizes as Record<string, unknown>;
    const top = typeof s.top === 'string' ? s.top.trim().slice(0, 16) : '';
    const bottom = typeof s.bottom === 'string' ? s.bottom.trim().slice(0, 16) : '';
    const shoes = typeof s.shoes === 'string' ? s.shoes.trim().slice(0, 16) : '';
    if (top || bottom || shoes) {
      out.defaultSizes = {
        ...(top ? { top } : {}),
        ...(bottom ? { bottom } : {}),
        ...(shoes ? { shoes } : {}),
      };
    }
  }
  if (Array.isArray(obj.preferredStyles)) {
    out.preferredStyles = obj.preferredStyles
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim().slice(0, 24))
      .slice(0, 12);
  }
  if (Array.isArray(obj.avoidTags)) {
    out.avoidTags = obj.avoidTags
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim().slice(0, 24))
      .slice(0, 12);
  }
  if (typeof obj.portraitNote === 'string' && obj.portraitNote.trim() !== '') {
    out.portraitNote = obj.portraitNote.trim().slice(0, 120);
  }
  return out;
}

const VALID_QUALITIES = new Set<RenderQualitySetting>(['fast', 'standard', 'hd']);
const VALID_DISPATCH_MODES = new Set<RenderDispatchMode>(['foreground', 'background']);

export class SettingsServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'SettingsServiceError';
  }
}

function fail(message: string): never {
  throw new SettingsServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '****';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function getOrigin(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

function validateHttpUrl(raw: string, field: string, allowEmpty = false): string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    if (allowEmpty) return '';
    fail(`${field} must be a valid http(s) URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    fail(`${field} must be a valid http(s) URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    fail(`${field} must use http or https without embedded credentials`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    fail(`${field} host is not allowed`);
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

export class SettingsService {
  private readonly fetchImpl: SettingsFetch;
  private readonly discoveredModelCache = new Map<string, { model: string; expiresAt: number }>();

  public constructor(
    private readonly database: SqliteDatabase,
    fetchImpl?: SettingsFetch,
  ) {
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public get(): AppSettingsView {
    const stored = this.readAllRaw();
    const rawVlm = this.getRawVlmConfig();
    const vlmModel = this.getRawVlmModel();
    const vlmKey = rawVlm.apiKey;
    const envComfy = (process.env.COMFYUI_URL ?? '').trim().replace(/\/+$/, '');

    const view: AppSettingsView = {
      defaultPortraitRef:
        typeof stored.defaultPortraitRef === 'string' && stored.defaultPortraitRef.trim() !== ''
          ? stored.defaultPortraitRef
          : DEFAULT_PORTRAIT_REF,
      defaultPoseRef:
        typeof stored.defaultPoseRef === 'string' && stored.defaultPoseRef.trim() !== ''
          ? stored.defaultPoseRef
          : DEFAULT_POSE_REF,
      quality:
        typeof stored.quality === 'string' && VALID_QUALITIES.has(stored.quality as RenderQualitySetting)
          ? (stored.quality as RenderQualitySetting)
          : DEFAULT_RENDER_QUALITY,
      renderDispatchMode:
        typeof stored.renderDispatchMode === 'string' &&
        VALID_DISPATCH_MODES.has(stored.renderDispatchMode as RenderDispatchMode)
          ? (stored.renderDispatchMode as RenderDispatchMode)
          : DEFAULT_RENDER_DISPATCH_MODE,
      weeklyBudget:
        typeof stored.weeklyBudget === 'number' && Number.isFinite(stored.weeklyBudget) && stored.weeklyBudget >= 0
          ? stored.weeklyBudget
          : DEFAULT_WEEKLY_BUDGET,
      vlmEndpoint: typeof stored.vlmEndpoint === 'string' ? stored.vlmEndpoint : '',
      vlmModel,
      hasVlmKey: vlmKey.trim().length > 0,
      vlmApiKeyMasked: maskApiKey(vlmKey),
      comfyEndpoint:
        typeof stored.comfyEndpoint === 'string'
          ? stored.comfyEndpoint
          : envComfy,
      weatherCity:
        typeof stored.weatherCity === 'string' && stored.weatherCity.trim() !== ''
          ? stored.weatherCity.trim()
          : '上海',
      userProfile: normalizeUserProfile(stored.userProfile),
      notifyDone: typeof stored.notifyDone === 'boolean' ? stored.notifyDone : true,
      notifyIdle: typeof stored.notifyIdle === 'boolean' ? stored.notifyIdle : true,
    };

    if (stored.advancedProviders !== undefined) {
      view.advancedProviders = stored.advancedProviders;
    }

    return view;
  }

  public getUserProfile(): UserProfile {
    const stored = this.readAllRaw();
    return normalizeUserProfile(stored.userProfile);
  }

  public getRawVlmConfig(): { endpoint: string; apiKey: string } {
    const stored = this.readAllRaw();
    const endpoint = typeof stored.vlmEndpoint === 'string' ? stored.vlmEndpoint.trim() : '';
    const rawKey = typeof stored.vlmApiKey === 'string' ? stored.vlmApiKey.trim() : '';
    const keyOrigin = typeof stored.vlmKeyOrigin === 'string' ? stored.vlmKeyOrigin.trim() : '';
    const endpointOrigin = getOrigin(endpoint);
    const apiKey = keyOrigin && keyOrigin !== endpointOrigin ? '' : rawKey;
    return { endpoint, apiKey };
  }

  public getRawVlmModel(): string {
    const stored = this.readAllRaw();
    return typeof stored.vlmModel === 'string' ? stored.vlmModel.trim() : '';
  }

  public async resolveVlmModel(endpoint: string, apiKey: string, configuredModel?: string): Promise<string> {
    const direct = (configuredModel ?? '').trim();
    if (direct) return direct;
    const cleanEndpoint = endpoint.trim().replace(/\/+$/, '');
    if (!cleanEndpoint) return 'gpt-4o-mini';

    const cached = this.discoveredModelCache.get(cleanEndpoint);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.model;
    }

    const probeUrl = cleanEndpoint.endsWith('/chat/completions')
      ? cleanEndpoint.replace(/\/chat\/completions$/, '/models')
      : `${cleanEndpoint}/models`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const res = await this.fetchImpl(probeUrl, { method: 'GET', headers, signal: controller.signal });
      if (res.ok) {
        const parsed = (await res.json()) as unknown;
        const dataList = isRecord(parsed) && Array.isArray(parsed.data) ? parsed.data : [];
        const firstId = isRecord(dataList[0]) && typeof dataList[0].id === 'string' ? dataList[0].id.trim() : '';
        if (firstId) {
          this.discoveredModelCache.set(cleanEndpoint, { model: firstId, expiresAt: Date.now() + 10 * 60_000 });
          return firstId;
        }
      }
    } catch {
      // ignore probe failure and fall back
    } finally {
      clearTimeout(timer);
    }
    return 'gpt-4o-mini';
  }

  public update(input: unknown): AppSettingsView {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!ALLOWED_UPDATE_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }

    const now = utcNow();
    const previousEndpoint = this.getRawVlmConfig().endpoint;
    const writes: Array<{ key: string; valueJson: string | null }> = [];
    const hasNewVlmKey =
      'vlmApiKey' in input && typeof input.vlmApiKey === 'string' && input.vlmApiKey.trim() !== '';
    let nextVlmEndpoint: string | undefined;

    if ('defaultPortraitRef' in input && input.defaultPortraitRef !== undefined) {
      if (typeof input.defaultPortraitRef !== 'string' || input.defaultPortraitRef.trim() === '' || input.defaultPortraitRef.trim().length > 200) {
        fail('defaultPortraitRef must be a non-empty string');
      }
      writes.push({ key: 'defaultPortraitRef', valueJson: JSON.stringify(input.defaultPortraitRef.trim()) });
    }

    if ('defaultPoseRef' in input && input.defaultPoseRef !== undefined) {
      if (typeof input.defaultPoseRef !== 'string' || input.defaultPoseRef.trim() === '' || input.defaultPoseRef.trim().length > 200) {
        fail('defaultPoseRef must be a non-empty string');
      }
      writes.push({ key: 'defaultPoseRef', valueJson: JSON.stringify(input.defaultPoseRef.trim()) });
    }

    if ('quality' in input && input.quality !== undefined) {
      if (typeof input.quality !== 'string' || !VALID_QUALITIES.has(input.quality as RenderQualitySetting)) {
        fail('quality must be fast, standard, or hd');
      }
      writes.push({ key: 'quality', valueJson: JSON.stringify(input.quality) });
    }

    if ('renderDispatchMode' in input && input.renderDispatchMode !== undefined) {
      if (
        typeof input.renderDispatchMode !== 'string' ||
        !VALID_DISPATCH_MODES.has(input.renderDispatchMode as RenderDispatchMode)
      ) {
        fail('renderDispatchMode must be foreground or background');
      }
      writes.push({ key: 'renderDispatchMode', valueJson: JSON.stringify(input.renderDispatchMode) });
    }

    if ('weeklyBudget' in input && input.weeklyBudget !== undefined) {
      if (typeof input.weeklyBudget !== 'number' || !Number.isInteger(input.weeklyBudget) || input.weeklyBudget < 1 || input.weeklyBudget > 1000) {
        fail('weeklyBudget must be an integer between 1 and 1000');
      }
      writes.push({ key: 'weeklyBudget', valueJson: JSON.stringify(input.weeklyBudget) });
    }

    if ('vlmEndpoint' in input && input.vlmEndpoint !== undefined) {
      if (typeof input.vlmEndpoint !== 'string') fail('vlmEndpoint must be a string');
      const normalized = validateHttpUrl(input.vlmEndpoint, 'vlmEndpoint', true);
      nextVlmEndpoint = normalized;
      writes.push({ key: 'vlmEndpoint', valueJson: JSON.stringify(normalized) });

      const prevOrigin = getOrigin(previousEndpoint);
      const nextOrigin = getOrigin(normalized);
      if (prevOrigin !== '' && prevOrigin !== nextOrigin && !hasNewVlmKey) {
        writes.push({ key: 'vlmApiKey', valueJson: null });
        writes.push({ key: 'vlmKeyOrigin', valueJson: null });
      }
    }

    if ('vlmApiKey' in input && input.vlmApiKey !== undefined) {
      if (typeof input.vlmApiKey !== 'string') fail('vlmApiKey must be a string');
      const trimmed = input.vlmApiKey.trim();
      if (trimmed === '') {
        writes.push({ key: 'vlmApiKey', valueJson: null });
        writes.push({ key: 'vlmKeyOrigin', valueJson: null });
      } else {
        if (trimmed.length > 512) fail('vlmApiKey must be at most 512 characters');
        writes.push({ key: 'vlmApiKey', valueJson: JSON.stringify(trimmed) });
        const origin = getOrigin(nextVlmEndpoint ?? previousEndpoint);
        writes.push({ key: 'vlmKeyOrigin', valueJson: origin ? JSON.stringify(origin) : null });
      }
    }

    if ('vlmModel' in input && input.vlmModel !== undefined) {
      if (typeof input.vlmModel !== 'string') fail('vlmModel must be a string');
      const trimmed = input.vlmModel.trim();
      if (trimmed.length > 120) fail('vlmModel must be at most 120 characters');
      writes.push({ key: 'vlmModel', valueJson: trimmed === '' ? null : JSON.stringify(trimmed) });
    }

    if ('comfyEndpoint' in input && input.comfyEndpoint !== undefined) {
      if (typeof input.comfyEndpoint !== 'string') fail('comfyEndpoint must be a string');
      const normalized = validateHttpUrl(input.comfyEndpoint, 'comfyEndpoint', true);
      writes.push({ key: 'comfyEndpoint', valueJson: JSON.stringify(normalized) });
    }

    if ('weatherCity' in input && input.weatherCity !== undefined) {
      if (typeof input.weatherCity !== 'string') fail('weatherCity must be a string');
      const trimmed = input.weatherCity.trim();
      if (trimmed.length > 40) fail('weatherCity must be at most 40 characters');
      writes.push({ key: 'weatherCity', valueJson: trimmed === '' ? null : JSON.stringify(trimmed) });
    }

    if ('userProfile' in input && input.userProfile !== undefined) {
      if (!isRecord(input.userProfile)) fail('userProfile must be an object');
      const normalizedProfile = normalizeUserProfile(input.userProfile);
      writes.push({ key: 'userProfile', valueJson: JSON.stringify(normalizedProfile) });
    }

    if ('notifyDone' in input && input.notifyDone !== undefined) {
      if (typeof input.notifyDone !== 'boolean') fail('notifyDone must be a boolean');
      writes.push({ key: 'notifyDone', valueJson: JSON.stringify(input.notifyDone) });
    }

    if ('notifyIdle' in input && input.notifyIdle !== undefined) {
      if (typeof input.notifyIdle !== 'boolean') fail('notifyIdle must be a boolean');
      writes.push({ key: 'notifyIdle', valueJson: JSON.stringify(input.notifyIdle) });
    }

    if ('advancedProviders' in input && input.advancedProviders !== undefined) {
      const serialized = JSON.stringify(input.advancedProviders);
      if (serialized === undefined) fail('advancedProviders must be JSON serializable');
      writes.push({ key: 'advancedProviders', valueJson: serialized });
    }

    this.database.transaction(() => {
      for (const write of writes) {
        if (write.valueJson === null) {
          this.database.prepare('DELETE FROM app_settings WHERE key = ?').run(write.key);
        } else {
          this.database
            .prepare(
              `INSERT INTO app_settings (key, value_json, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
            )
            .run(write.key, write.valueJson, now);
        }
      }
    })();

    return this.get();
  }

  public setSetting(key: string, value: unknown): void {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) fail(`setting ${key} must be JSON serializable`);
    this.database
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, serialized, utcNow());
  }

  public async testConnection(input: unknown): Promise<TestConnectionResult> {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (key !== 'target' && key !== 'endpoint' && key !== 'apiKey') {
        fail(`unknown field: ${key}`);
      }
    }
    const target = input.target;
    if (target !== 'comfyui' && target !== 'vlm') {
      fail('target must be comfyui or vlm');
    }
    if (typeof input.endpoint !== 'string') {
      fail('endpoint must be a non-empty URL string');
    }
    const baseUrl = validateHttpUrl(input.endpoint, 'endpoint', false);
    if (input.apiKey !== undefined && typeof input.apiKey !== 'string') {
      fail('apiKey must be a string');
    }
    const providedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    let storedKey = '';
    if (target === 'vlm' && !providedKey) {
      const rawVlm = this.getRawVlmConfig();
      if (rawVlm.endpoint && rawVlm.apiKey) {
        try {
          const inputUrl = new URL(baseUrl);
          const storedUrl = new URL(rawVlm.endpoint);
          const normPath = (p: string) => p.replace(/\/+$/, '') || '/';
          if (
            inputUrl.origin === storedUrl.origin &&
            normPath(inputUrl.pathname) === normPath(storedUrl.pathname)
          ) {
            storedKey = rawVlm.apiKey;
          }
        } catch {
          // Do not fall back to stored key if endpoint URLs cannot be compared
        }
      }
    }
    const effectiveKey = providedKey || storedKey;

    const probeUrl = target === 'comfyui' ? `${baseUrl}/system_stats` : `${baseUrl}/models`;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (effectiveKey) {
      headers.authorization = `Bearer ${effectiveKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    const start = Date.now();
    try {
      const response = await this.fetchImpl(probeUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      if (!response.ok) {
        return {
          ok: false,
          latencyMs,
          info: `HTTP ${response.status} ${response.statusText || 'Error'}`.trim(),
        };
      }
      const rawText = await response.text();
      let parsed: unknown;
      try {
        parsed = rawText ? JSON.parse(rawText) : {};
      } catch {
        return {
          ok: false,
          latencyMs,
          info: 'Invalid JSON response from target endpoint',
        };
      }
      if (target === 'comfyui') {
        const system = isRecord(parsed) && isRecord(parsed.system) ? parsed.system : undefined;
        const devices = isRecord(parsed) && Array.isArray(parsed.devices) ? parsed.devices : [];
        const version = typeof system?.comfyui_version === 'string' ? `ComfyUI ${system.comfyui_version}` : 'ComfyUI';
        const firstDevice = isRecord(devices[0]) && typeof devices[0].name === 'string' ? devices[0].name.split(':')[0] || devices[0].name : '';
        const gpuName = isRecord(devices[0]) && typeof devices[0].name === 'string' ? devices[0].name : '';
        const info = gpuName ? `${version} · ${gpuName}` : firstDevice ? `${version} · ${firstDevice}` : version;
        return { ok: true, latencyMs, info };
      }
      const dataList = isRecord(parsed) && Array.isArray(parsed.data) ? parsed.data : [];
      const models = dataList
        .map((m) => (isRecord(m) && typeof m.id === 'string' ? m.id.trim() : ''))
        .filter((id) => id.length > 0)
        .slice(0, 20);
      const firstId = models[0] ?? '';
      const info = dataList.length > 0
        ? `OpenAI-compatible (${dataList.length} models${firstId ? `: ${firstId}` : ''})`
        : 'VLM endpoint reachable';
      return { ok: true, latencyMs, info, ...(models.length > 0 ? { models } : {}) };
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - start);
      const isAbort = error instanceof Error && error.name === 'AbortError';
      return {
        ok: false,
        latencyMs,
        info: isAbort ? 'Connection timed out (5000ms)' : 'Connection failed or unreachable',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private readAllRaw(): Record<string, unknown> {
    const rows = this.database
      .prepare('SELECT key, value_json FROM app_settings')
      .all() as Array<{ key: string; value_json: string }>;
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      try {
        result[row.key] = JSON.parse(row.value_json);
      } catch {
        // ignore corrupted row
      }
    }
    return result;
  }
}
