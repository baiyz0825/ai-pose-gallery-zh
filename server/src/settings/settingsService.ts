import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';

export const DEFAULT_PORTRAIT_REF = 'builtin:f71f980dde3';
export const DEFAULT_POSE_REF = 'builtin:full_single_P015_front';
export const DEFAULT_RENDER_QUALITY = 'standard' as const;
export const DEFAULT_WEEKLY_BUDGET = 30;

export type RenderQualitySetting = 'fast' | 'standard' | 'hd';

export type AppSettingsView = {
  defaultPortraitRef: string;
  defaultPoseRef: string;
  quality: RenderQualitySetting;
  weeklyBudget: number;
  vlmEndpoint: string;
  hasVlmKey: boolean;
  vlmApiKeyMasked: string;
  comfyEndpoint: string;
  notifyDone: boolean;
  notifyIdle: boolean;
  advancedProviders?: unknown;
};

export type TestConnectionResult = {
  ok: boolean;
  latencyMs: number;
  info: string;
};

export type SettingsFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const ALLOWED_UPDATE_FIELDS = new Set([
  'defaultPortraitRef',
  'defaultPoseRef',
  'quality',
  'weeklyBudget',
  'vlmEndpoint',
  'vlmApiKey',
  'comfyEndpoint',
  'notifyDone',
  'notifyIdle',
  'advancedProviders',
]);

const VALID_QUALITIES = new Set<RenderQualitySetting>(['fast', 'standard', 'hd']);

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

  public constructor(
    private readonly database: SqliteDatabase,
    fetchImpl?: SettingsFetch,
  ) {
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public get(): AppSettingsView {
    const stored = this.readAllRaw();
    const vlmKey = this.getRawVlmConfig().apiKey;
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
      weeklyBudget:
        typeof stored.weeklyBudget === 'number' && Number.isFinite(stored.weeklyBudget) && stored.weeklyBudget >= 0
          ? stored.weeklyBudget
          : DEFAULT_WEEKLY_BUDGET,
      vlmEndpoint: typeof stored.vlmEndpoint === 'string' ? stored.vlmEndpoint : '',
      hasVlmKey: vlmKey.trim().length > 0,
      vlmApiKeyMasked: maskApiKey(vlmKey),
      comfyEndpoint:
        typeof stored.comfyEndpoint === 'string'
          ? stored.comfyEndpoint
          : envComfy,
      notifyDone: typeof stored.notifyDone === 'boolean' ? stored.notifyDone : true,
      notifyIdle: typeof stored.notifyIdle === 'boolean' ? stored.notifyIdle : true,
    };

    if (stored.advancedProviders !== undefined) {
      view.advancedProviders = stored.advancedProviders;
    }

    return view;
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

    if ('comfyEndpoint' in input && input.comfyEndpoint !== undefined) {
      if (typeof input.comfyEndpoint !== 'string') fail('comfyEndpoint must be a string');
      const normalized = validateHttpUrl(input.comfyEndpoint, 'comfyEndpoint', true);
      writes.push({ key: 'comfyEndpoint', valueJson: JSON.stringify(normalized) });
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
      const firstId = isRecord(dataList[0]) && typeof dataList[0].id === 'string' ? dataList[0].id : '';
      const info = dataList.length > 0
        ? `OpenAI-compatible (${dataList.length} models${firstId ? `: ${firstId}` : ''})`
        : 'VLM endpoint reachable';
      return { ok: true, latencyMs, info };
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
