import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createBusinessServer } from '../src/http/server.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAQAAAC1HAwCAAAAEElEQVR42mNk+M/wH4QYGBgAAAQAAQEGAP3E3mQAAAAASUVORK5CYII=',
  'base64',
);
const JPEG = Buffer.from('ffd8ffc0001108000200030301011100021100031100ffd9', 'hex');
const WEBP = Buffer.from([
  ...Buffer.from('RIFF'), 0x16, 0x00, 0x00, 0x00, ...Buffer.from('WEBP'),
  ...Buffer.from('VP8X'), 0x0a, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

type UploadFixture = {
  baseUrl: string;
  database: ReturnType<typeof createDatabase>;
};

async function withUploadFixture(run: (fixture: UploadFixture) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'assets-upload-'));
  const database = createDatabase(':memory:');
  const contentStore = new ContentAddressedStore(root);
  const server = createBusinessServer({ database, contentStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run({ baseUrl, database });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}

function buildMultipartBody(
  boundary: string,
  parts: Array<{ name: string; filename?: string; contentType?: string; data: Buffer }>,
): Uint8Array<ArrayBuffer> {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition = part.filename !== undefined
      ? `form-data; name="${part.name}"; filename="${part.filename}"`
      : `form-data; name="${part.name}"`;
    const headers = [`--${boundary}`, `Content-Disposition: ${disposition}`];
    if (part.contentType !== undefined) {
      headers.push(`Content-Type: ${part.contentType}`);
    }
    chunks.push(Buffer.from(`${headers.join('\r\n')}\r\n\r\n`, 'utf8'));
    chunks.push(part.data);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  const combined = Buffer.concat(chunks);
  const out = new Uint8Array(new ArrayBuffer(combined.byteLength));
  out.set(combined);
  return out;
}

test('uploads PNG, JPEG, and WebP via multipart/form-data and serves content back', async () => {
  await withUploadFixture(async ({ baseUrl }) => {
    const cases = [
      { bytes: PNG, filename: 'shirt.png', mime: 'image/png', width: 1, height: 2 },
      { bytes: JPEG, filename: 'jacket.jpeg', mime: 'image/jpeg', width: 3, height: 2 },
      { bytes: WEBP, filename: 'shoes.webp', mime: 'image/webp', width: 1, height: 1 },
    ] as const;

    for (const item of cases) {
      const boundary = `----testboundary-${item.mime.replace('/', '-')}`;
      const body = buildMultipartBody(boundary, [
        { name: 'meta', data: Buffer.from('ignored-field') },
        { name: 'file', filename: item.filename, contentType: item.mime, data: item.bytes },
      ]);
      const response = await fetch(`${baseUrl}/api/assets?kind=wardrobe&source=upload`, {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary="${boundary}"` },
        body,
      });
      assert.equal(response.status, 201);
      const json = (await response.json()) as { data: Record<string, unknown> };
      assert.equal(json.data.kind, 'wardrobe');
      assert.equal(json.data.source, 'upload');
      assert.equal(json.data.mime, item.mime);
      assert.equal(json.data.width, item.width);
      assert.equal(json.data.height, item.height);
      assert.equal('storageKey' in json.data, false);

      const content = await fetch(`${baseUrl}${json.data.contentUrl as string}`);
      assert.equal(content.status, 200);
      assert.equal(content.headers.get('content-type'), item.mime);
      assert.deepEqual(Buffer.from(await content.arrayBuffer()), item.bytes);
    }
  });
});

test('uploads raw binary streams and falls back to magic bytes for empty or octet-stream MIME', async () => {
  await withUploadFixture(async ({ baseUrl }) => {
    const rawRes = await fetch(`${baseUrl}/api/assets?kind=wardrobe&source=outfit_composite`, {
      method: 'POST',
      headers: {
        'content-type': 'image/png',
        'x-filename': encodeURIComponent('套装合成.png'),
      },
      body: PNG,
    });
    assert.equal(rawRes.status, 201);
    const rawJson = (await rawRes.json()) as { data: Record<string, unknown> };
    assert.equal(rawJson.data.mime, 'image/png');
    assert.equal(rawJson.data.source, 'outfit_composite');

    const octetRes = await fetch(`${baseUrl}/api/assets?kind=reference`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: JPEG,
    });
    assert.equal(octetRes.status, 201);
    const octetJson = (await octetRes.json()) as { data: Record<string, unknown> };
    assert.equal(octetJson.data.mime, 'image/jpeg');
    assert.equal(octetJson.data.kind, 'reference');

    const boundary = '----octetmultipart';
    const mpBody = buildMultipartBody(boundary, [
      { name: 'file', filename: 'unknown-bin', contentType: 'application/octet-stream', data: WEBP },
    ]);
    const mpOctetRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: mpBody,
    });
    assert.equal(mpOctetRes.status, 201);
    const mpOctetJson = (await mpOctetRes.json()) as { data: Record<string, unknown> };
    assert.equal(mpOctetJson.data.mime, 'image/webp');

    const mpNoCtBoundary = '----noctmultipart';
    const mpNoCtBody = buildMultipartBody(mpNoCtBoundary, [
      { name: 'file', filename: 'img', data: JPEG },
    ]);
    const mpNoCtRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${mpNoCtBoundary}` },
      body: mpNoCtBody,
    });
    assert.equal(mpNoCtRes.status, 201);
    const mpNoCtJson = (await mpNoCtRes.json()) as { data: Record<string, unknown> };
    assert.equal(mpNoCtJson.data.mime, 'image/jpeg');
  });
});

test('deduplicates identical image bytes across different asset kinds', async () => {
  await withUploadFixture(async ({ baseUrl, database }) => {
    const firstRes = await fetch(`${baseUrl}/api/assets?kind=reference&source=builtin_gallery`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: PNG,
    });
    assert.equal(firstRes.status, 201);
    const first = (await firstRes.json()) as { data: Record<string, unknown> };

    const secondRes = await fetch(`${baseUrl}/api/assets?kind=wardrobe&source=upload`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: PNG,
    });
    assert.equal(secondRes.status, 201);
    const second = (await secondRes.json()) as { data: Record<string, unknown> };

    assert.equal(second.data.id, first.data.id);
    assert.equal(second.data.sha256, first.data.sha256);
    assert.equal(second.data.kind, 'reference');
    const count = database.prepare('SELECT COUNT(*) AS cnt FROM asset_objects').get() as { cnt: number };
    assert.equal(count.cnt, 1);
  });
});

test('rejects empty, oversized, unsupported, mismatched MIME, and invalid kind uploads', async () => {
  await withUploadFixture(async ({ baseUrl }) => {
    const emptyRaw = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: Buffer.alloc(0),
    });
    assert.equal(emptyRaw.status, 400);
    assert.equal(((await emptyRaw.json()) as { error: { code: string } }).error.code, 'EMPTY_INPUT');

    const emptyMpBoundary = '----empty';
    const emptyMp = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${emptyMpBoundary}` },
      body: buildMultipartBody(emptyMpBoundary, [{ name: 'file', filename: 'empty.png', data: Buffer.alloc(0) }]),
    });
    assert.equal(emptyMp.status, 400);
    assert.equal(((await emptyMp.json()) as { error: { code: string } }).error.code, 'EMPTY_INPUT');

    const invalidKind = await fetch(`${baseUrl}/api/assets?kind=invalid`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: PNG,
    });
    assert.equal(invalidKind.status, 422);
    assert.equal(((await invalidKind.json()) as { error: { code: string } }).error.code, 'INVALID_ASSET_KIND');

    const svgRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/svg+xml' },
      body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    assert.equal(svgRes.status, 415);
    assert.equal(((await svgRes.json()) as { error: { code: string } }).error.code, 'UNSUPPORTED_FORMAT');

    const mismatchRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: JPEG,
    });
    assert.equal(mismatchRes.status, 415);
    assert.equal(((await mismatchRes.json()) as { error: { code: string } }).error.code, 'MIME_MISMATCH');

    const maxBytes = 12 * 1024 * 1024;
    const justOverDecoded = Buffer.concat([PNG, Buffer.alloc(maxBytes + 1 - PNG.byteLength)]);
    const overRawRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: justOverDecoded,
    });
    assert.equal(overRawRes.status, 413);
    assert.equal(((await overRawRes.json()) as { error: { code: string } }).error.code, 'MAX_SIZE_EXCEEDED');

    const mpOverDecodedBoundary = '----over12m';
    const mpOverDecoded = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${mpOverDecodedBoundary}` },
      body: buildMultipartBody(mpOverDecodedBoundary, [
        { name: 'file', filename: 'big.png', contentType: 'image/png', data: justOverDecoded },
      ]),
    });
    assert.equal(mpOverDecoded.status, 413);
    assert.equal(((await mpOverDecoded.json()) as { error: { code: string } }).error.code, 'MAX_SIZE_EXCEEDED');

    const exact12MiBPng = Buffer.concat([PNG, Buffer.alloc(maxBytes - PNG.byteLength)]);
    const mpExactBoundary = '----exact12m';
    const mpExact = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${mpExactBoundary}` },
      body: buildMultipartBody(mpExactBoundary, [
        { name: 'file', filename: 'exact12m.png', contentType: 'image/png', data: exact12MiBPng },
      ]),
    });
    assert.equal(mpExact.status, 201);

    const overMultipartCap = Buffer.alloc(maxBytes + 128 * 1024 + 10);
    const mpOverCapRes = await fetch(`${baseUrl}/api/assets`, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=----huge' },
      body: overMultipartCap,
    });
    assert.equal(mpOverCapRes.status, 413);
    assert.equal(((await mpOverCapRes.json()) as { error: { code: string } }).error.code, 'MAX_SIZE_EXCEEDED');
  });
});
