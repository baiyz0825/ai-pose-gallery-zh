import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import type { CatalogRepository } from '../catalog/catalogStore.js';
import type { SqliteDatabase } from '../db/database.js';
import type { ComfyClient } from '../render/comfyClient.js';
import type { ComfySerialQueue } from '../render/comfyQueue.js';

export const MAX_JSON_BYTES = 1024 * 1024;

export type HttpError = {
  status: number;
  code: string;
  message: string;
};

export type SubRouterContext = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  catalog?: CatalogRepository;
  getComfyClient: () => ComfyClient | undefined;
  comfyQueue: ComfySerialQueue;
};

export type SubRouter = (
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
) => Promise<boolean>;

export function httpError(status: number, code: string, message: string): HttpError {
  return { status, code, message };
}

export function isHttpError(value: unknown): value is HttpError {
  return (
    !(value instanceof Error) &&
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    'code' in value &&
    'message' in value
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw httpError(400, 'INVALID_PATH', 'Path contains an invalid identifier');
  }
}

export async function readJsonBody(request: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    request.resume();
    throw httpError(413, 'BODY_TOO_LARGE', 'Request body exceeds the 1 MiB limit');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > maxBytes) {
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

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  response.end(payload);
}
