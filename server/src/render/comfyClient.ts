export type ComfyClientErrorCode =
  | 'rejected'
  | 'unknown_submission'
  | 'temporary'
  | 'unavailable'
  | 'invalid_request'
  | 'invalid_response';

export class ComfyClientError extends Error {
  readonly code: ComfyClientErrorCode;
  readonly kind: ComfyClientErrorCode;
  readonly status?: number;

  constructor(code: ComfyClientErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'ComfyClientError';
    this.code = code;
    this.kind = code;
    this.status = status;
  }
}

export class ComfySubmissionRejectedError extends ComfyClientError {
  constructor(status: number) {
    super('rejected', `ComfyUI rejected the prompt request (HTTP ${status})`, status);
    this.name = 'ComfySubmissionRejectedError';
  }
}

export class ComfySubmissionUnknownError extends ComfyClientError {
  constructor(status?: number) {
    super(
      'unknown_submission',
      'ComfyUI submission result is unknown; the server may have accepted the prompt. Check queue or history before submitting again.',
      status,
    );
    this.name = 'ComfySubmissionUnknownError';
  }
}

export class ComfyTemporaryError extends ComfyClientError {
  constructor(status: number) {
    super('temporary', `ComfyUI temporarily failed the request (HTTP ${status})`, status);
    this.name = 'ComfyTemporaryError';
  }
}

export class ComfyUnavailableError extends ComfyClientError {
  constructor() {
    super('unavailable', 'ComfyUI is unavailable or the request was aborted');
    this.name = 'ComfyUnavailableError';
  }
}

export class ComfyInvalidRequestError extends ComfyClientError {
  constructor(message: string) {
    super('invalid_request', message);
    this.name = 'ComfyInvalidRequestError';
  }
}

export class ComfyInvalidResponseError extends ComfyClientError {
  constructor() {
    super('invalid_response', 'ComfyUI returned an invalid response');
    this.name = 'ComfyInvalidResponseError';
  }
}

export type ComfyFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ComfyClientOptions {
  baseUrl: string;
  apiKey?: string;
  fetch?: ComfyFetch;
  fetchImpl?: ComfyFetch;
  timeoutMs?: number;
}

export interface ComfyRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ComfyHistoryEntry {
  status?: {
    status_str?: string;
    completed?: boolean;
    messages?: unknown[];
    [key: string]: unknown;
  };
  outputs?: Record<string, unknown>;
  prompt?: unknown;
  [key: string]: unknown;
}

export type ComfyHistory = Record<string, ComfyHistoryEntry>;

export type ComfyQueueItem = unknown[];

export interface ComfyQueue {
  queue_running: ComfyQueueItem[];
  queue_pending: ComfyQueueItem[];
  exec_info?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ComfyViewFile {
  filename: string;
  subfolder: string;
  type: string;
}

export interface ComfyViewResult {
  bytes: Uint8Array;
  mimeType: string;
  file: ComfyViewFile;
}

export interface ComfyUploadResult {
  name: string;
  subfolder: string;
  type: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_PARAMETER_LENGTH = 512;

function invalidParameter(name: string): never {
  throw new ComfyInvalidRequestError(`Invalid ComfyUI ${name}`);
}

function validatePromptId(promptId: string): string {
  if (
    typeof promptId !== 'string' ||
    promptId.length === 0 ||
    promptId.length > 256 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(promptId)
  ) {
    return invalidParameter('prompt id');
  }
  return promptId;
}

function validateFilename(filename: string): string {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename.length > MAX_PARAMETER_LENGTH ||
    filename === '.' ||
    filename === '..' ||
    /[\\/\u0000-\u001f\u007f?&#%]/.test(filename)
  ) {
    return invalidParameter('filename');
  }
  return filename;
}

function validateSubfolder(subfolder: string): string {
  if (typeof subfolder !== 'string' || subfolder.length > MAX_PARAMETER_LENGTH) {
    return invalidParameter('subfolder');
  }
  if (subfolder === '') return subfolder;
  if (
    subfolder.startsWith('/') ||
    subfolder.endsWith('/') ||
    subfolder.includes('\\') ||
    /[\u0000-\u001f\u007f?&#%]/.test(subfolder) ||
    subfolder.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    return invalidParameter('subfolder');
  }
  return subfolder;
}

function validateType(type: string): string {
  if (typeof type !== 'string' || type.length === 0 || type.length > 32 || !/^[A-Za-z0-9_-]+$/.test(type)) {
    return invalidParameter('view type');
  }
  return type;
}

function parseBaseUrl(baseUrl: string): string {
  if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
    return invalidParameter('base URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return invalidParameter('base URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return invalidParameter('base URL');
  }
  // A credential must never be smuggled into a request URL through the base URL.
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

function jsonObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export class ComfyClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: ComfyFetch;
  private readonly timeoutMs: number;

  constructor(options: ComfyClientOptions) {
    this.baseUrl = parseBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey?.trim() ?? '';
    this.fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch.bind(globalThis);
    if (typeof this.fetchImpl !== 'function') {
      throw new ComfyInvalidRequestError('A fetch implementation is required');
    }
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new ComfyInvalidRequestError('Invalid ComfyUI request timeout');
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  async uploadImage(
    bytes: Uint8Array,
    filename: string,
    options: ComfyRequestOptions = {},
  ): Promise<ComfyUploadResult> {
    const safeFilename = validateFilename(filename);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw new ComfyInvalidRequestError('Image bytes are required');
    const form = new FormData();
    const imageBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    form.append('image', new Blob([imageBuffer]), safeFilename);
    form.append('overwrite', 'true');
    return this.request('/upload/image', {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: form,
    }, options, 'upload', async (response) => {
      const body = jsonObject(await this.readJson(response));
      if (!body || typeof body.name !== 'string') throw new ComfyInvalidResponseError();
      return {
        name: validateFilename(body.name),
        subfolder: validateSubfolder(typeof body.subfolder === 'string' ? body.subfolder : ''),
        type: validateType(typeof body.type === 'string' ? body.type : 'input'),
      };
    });
  }

  async submitPrompt(
    workflow: Record<string, unknown>,
    clientId?: string,
    options: ComfyRequestOptions = {},
  ): Promise<{ promptId: string }> {
    return this.request('/prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ prompt: workflow, ...(clientId === undefined ? {} : { client_id: clientId }) }),
    }, options, 'submission', async (response) => {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new ComfySubmissionUnknownError(response.status);
      }
      const promptId = jsonObject(body)?.prompt_id;
      if (typeof promptId !== 'string' || promptId.length === 0 || promptId.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(promptId)) {
        throw new ComfySubmissionUnknownError(response.status);
      }
      return { promptId };
    });
  }

  async getHistory(promptId: string, options: ComfyRequestOptions = {}): Promise<ComfyHistoryEntry | undefined> {
    const safePromptId = validatePromptId(promptId);
    return this.request(`/history/${encodeURIComponent(safePromptId)}`, {
      headers: { accept: 'application/json' },
    }, options, 'query', async (response) => {
      const body = await this.readJson(response);
      const history = jsonObject(body);
      if (!history) throw new ComfyInvalidResponseError();
      const entry = history[safePromptId];
      if (entry === undefined) return undefined;
      const parsedEntry = jsonObject(entry);
      if (!parsedEntry) throw new ComfyInvalidResponseError();
      return parsedEntry as ComfyHistoryEntry;
    });
  }

  async getQueue(options: ComfyRequestOptions = {}): Promise<ComfyQueue> {
    return this.request('/queue', {
      headers: { accept: 'application/json' },
    }, options, 'query', async (response) => {
      const body = await this.readJson(response);
      const queue = jsonObject(body);
      if (!queue) throw new ComfyInvalidResponseError();
      return queue as ComfyQueue;
    });
  }

  async interrupt(options: ComfyRequestOptions = {}): Promise<void> {
    await this.request('/interrupt', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({}),
    }, options, 'query', async () => undefined);
  }

  /** Ask ComfyUI to unload cached models and release memory (safe no-op when unsupported). */
  async freeMemory(options: ComfyRequestOptions = {}): Promise<void> {
    await this.request('/free', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    }, options, 'query', async () => undefined);
  }

  async deleteQueueItems(promptIds: string[], options: ComfyRequestOptions = {}): Promise<void> {
    const safeIds = promptIds.map((id) => validatePromptId(id));
    if (safeIds.length === 0) return;
    await this.request('/queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ delete: safeIds }),
    }, options, 'query', async () => undefined);
  }

  async getSystemStats(options: ComfyRequestOptions = {}): Promise<Record<string, unknown>> {
    return this.request('/system_stats', {
      headers: { accept: 'application/json' },
    }, options, 'query', async (response) => {
      const body = await this.readJson(response);
      const stats = jsonObject(body);
      if (!stats) throw new ComfyInvalidResponseError();
      return stats;
    });
  }

  async getObjectInfo(nodeClass?: string, options: ComfyRequestOptions = {}): Promise<Record<string, unknown>> {
    let path = '/object_info';
    if (nodeClass !== undefined) {
      if (
        typeof nodeClass !== 'string' ||
        nodeClass.length === 0 ||
        nodeClass.length > 256 ||
        !/^[A-Za-z0-9_ .-]+$/.test(nodeClass) ||
        nodeClass === '.' ||
        nodeClass === '..'
      ) {
        return invalidParameter('node class');
      }
      path = `/object_info/${encodeURIComponent(nodeClass)}`;
    }
    return this.request(path, {
      headers: { accept: 'application/json' },
    }, options, 'query', async (response) => {
      const body = await this.readJson(response);
      const info = jsonObject(body);
      if (!info) throw new ComfyInvalidResponseError();
      return info;
    });
  }

  async getView(
    filename: string,
    subfolder?: string,
    type?: string,
    options?: ComfyRequestOptions,
  ): Promise<ComfyViewResult>;
  async getView(params: ComfyViewFile & ComfyRequestOptions): Promise<ComfyViewResult>;
  async getView(
    filenameOrParams: string | (ComfyViewFile & ComfyRequestOptions),
    subfolderOrOptions = '',
    type = 'output',
    options: ComfyRequestOptions = {},
  ): Promise<ComfyViewResult> {
    let filename: string;
    let subfolder: string;
    let requestType: string;
    let requestOptions: ComfyRequestOptions;
    if (typeof filenameOrParams === 'string') {
      filename = filenameOrParams;
      if (typeof subfolderOrOptions === 'object') {
        subfolder = '';
        requestType = 'output';
        requestOptions = subfolderOrOptions;
      } else {
        subfolder = subfolderOrOptions;
        requestType = type;
        requestOptions = options;
      }
    } else {
      filename = filenameOrParams.filename;
      subfolder = filenameOrParams.subfolder;
      requestType = filenameOrParams.type;
      requestOptions = filenameOrParams;
    }

    const safeFilename = validateFilename(filename);
    const safeSubfolder = validateSubfolder(subfolder);
    const safeType = validateType(requestType);
    const query = new URLSearchParams({ filename: safeFilename, subfolder: safeSubfolder, type: safeType });
    return this.request(`/view?${query.toString()}`, {}, requestOptions, 'query', async (response) => {
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch {
        throw new ComfyInvalidResponseError();
      }
      const mimeType = response.headers.get('content-type')?.split(';', 1)[0]?.trim() || 'application/octet-stream';
      return {
        bytes: new Uint8Array(buffer),
        mimeType,
        file: { filename: safeFilename, subfolder: safeSubfolder, type: safeType },
      };
    });
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new ComfyInvalidResponseError();
    }
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    options: ComfyRequestOptions,
    operation: 'submission' | 'query' | 'upload',
    parse: (response: Response) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ComfyInvalidRequestError('Invalid ComfyUI request timeout');
    }
    const abortFromCaller = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', abortFromCaller, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const headers = new Headers(init.headers);
    if (this.apiKey) headers.set('authorization', `Bearer ${this.apiKey}`);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, signal: controller.signal });
      if (!response.ok) {
        if (operation === 'submission') {
          if (response.status >= 400 && response.status < 500) throw new ComfySubmissionRejectedError(response.status);
          throw new ComfySubmissionUnknownError(response.status);
        }
        if (operation === 'upload' && response.status >= 400 && response.status < 500) {
          throw new ComfyClientError('rejected', `ComfyUI rejected the upload (HTTP ${response.status})`, response.status);
        }
        if (response.status >= 500) throw new ComfyTemporaryError(response.status);
        throw new ComfyClientError('rejected', `ComfyUI rejected the request (HTTP ${response.status})`, response.status);
      }
      return await parse(response);
    } catch (error) {
      if (error instanceof ComfyClientError) throw error;
      if (operation === 'submission') throw new ComfySubmissionUnknownError();
      if (timedOut || options.signal?.aborted) throw new ComfyUnavailableError();
      throw new ComfyUnavailableError();
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortFromCaller);
    }
  }
}

export { ComfySubmissionRejectedError as ComfyRejectedError };
