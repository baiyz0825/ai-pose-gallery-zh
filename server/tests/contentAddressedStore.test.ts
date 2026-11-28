import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { ContentAddressedStore, ContentAddressedStoreError } from '../src/assets/contentAddressedStore.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAQAAAC1HAwCAAAAEElEQVR42mNk+M/wH4QYGBgAAAQAAQEGAP3E3mQAAAAASUVORK5CYII=',
  'base64',
);
const JPEG = Buffer.from(
  'ffd8ffc0001108000200030301011100021100031100ffd9',
  'hex',
);
const WEBP = Buffer.from([
  ...Buffer.from('RIFF'), 0x16, 0x00, 0x00, 0x00, ...Buffer.from('WEBP'),
  ...Buffer.from('VP8X'), 0x0a, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

const fixtures = [
  { bytes: PNG, name: 'fixture.png', mime: 'image/png', extension: 'png', width: 1, height: 2 },
  { bytes: JPEG, name: 'fixture.jpg', mime: 'image/jpeg', extension: 'jpg', width: 3, height: 2 },
  { bytes: WEBP, name: 'fixture.webp', mime: 'image/webp', extension: 'webp', width: 1, height: 1 },
] as const;

type TempRoot = { root: string; close: () => void };

function createTempRoot(): TempRoot {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'content-addressed-store-'));
  return { root, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

test('stores PNG, JPEG, and WebP bytes with canonical metadata and resolves them', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);

  for (const fixture of fixtures) {
    const result = await store.put(fixture.bytes, fixture.name, fixture.mime);
    const hash = sha256(fixture.bytes);
    assert.deepEqual(result, {
      storageKey: `objects/sha256/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}.${fixture.extension}`,
      sha256: hash,
      mime: fixture.mime,
      extension: fixture.extension,
      byteSize: fixture.bytes.byteLength,
      width: fixture.width,
      height: fixture.height,
      created: true,
      deduplicated: false,
    });
    assert.deepEqual(await fs.promises.readFile(await store.resolve(result.storageKey)), fixture.bytes);
  }
});

test('deduplicates identical bytes across different original names without changing the object', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);

  const first = await store.put(PNG, 'first.png');
  const second = await store.put(PNG, 'renamed.png');

  assert.equal(first.created, true);
  assert.equal(first.deduplicated, false);
  assert.equal(second.created, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.storageKey, first.storageKey);
  assert.deepEqual(await fs.promises.readFile(await store.resolve(first.storageKey)), PNG);
  assert.deepEqual(
    await fs.promises.readdir(path.join(temp.root, 'objects', 'sha256', sha256(PNG).slice(0, 2), sha256(PNG).slice(2, 4))),
    [`${sha256(PNG)}.png`],
  );
});

test('keeps path-like and Unicode original names out of the storage key', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);

  for (const name of ['../outside.png', '/absolute/location.png', '中文图像.png']) {
    const result = await store.put(PNG, name);
    assert.equal(result.storageKey, `objects/sha256/${result.sha256.slice(0, 2)}/${result.sha256.slice(2, 4)}/${result.sha256}.png`);
    assert.doesNotMatch(result.storageKey, /\.\.|\\|\/absolute|中文/);
  }
});

test('rejects extension and declared MIME spoofing', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);

  await assert.rejects(store.put(PNG, 'image.jpg'), (error: unknown) => {
    assert(error instanceof ContentAddressedStoreError);
    assert.equal(error.code, 'UNSUPPORTED_FORMAT');
    assert.equal(error.message, 'Original extension does not match detected image type');
    return true;
  });
  await assert.rejects(store.put(PNG, 'image.png', 'image/jpeg'), (error: unknown) => {
    assert(error instanceof ContentAddressedStoreError);
    assert.equal(error.code, 'MIME_MISMATCH');
    assert.equal(error.message, 'Declared MIME does not match detected image type');
    return true;
  });
});

test('rejects SVG, text, empty, and oversized input', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);

  for (const [input, name, code, message] of [
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.svg', 'UNSUPPORTED_FORMAT', 'Unsupported image format'],
    [Buffer.from('plain text'), 'x.txt', 'UNSUPPORTED_FORMAT', 'Unsupported image format'],
    [Buffer.alloc(0), 'empty.png', 'EMPTY_INPUT', 'Input is empty'],
  ] as const) {
    await assert.rejects(store.put(input, name), (error: unknown) => {
      assert(error instanceof ContentAddressedStoreError);
      assert.equal(error.code, code);
      assert.equal(error.message, message);
      return true;
    });
  }
  const limited = new ContentAddressedStore(temp.root, { maxBytes: 10 });
  await assert.rejects(limited.put(PNG, 'too-large.png'), (error: unknown) => {
    assert(error instanceof ContentAddressedStoreError);
    assert.equal(error.code, 'MAX_SIZE_EXCEEDED');
    assert.equal(error.message, 'Input exceeds maximum allowed size');
    return true;
  });
});

test('rejects unsafe resolve keys and symlink escapes', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const store = new ContentAddressedStore(temp.root);
  const safe = await store.put(PNG, 'safe.png');
  for (const key of ['../outside', '/tmp/outside', 'objects\\..\\outside', 'objects/sha256/../outside']) {
    await assert.rejects(store.resolve(key), (error: unknown) => {
      assert(error instanceof ContentAddressedStoreError);
      assert.equal(error.code, 'INVALID_STORAGE_KEY');
      return true;
    });
  }
  assert.equal(await store.resolve(safe.storageKey), path.join(await fs.promises.realpath(temp.root), safe.storageKey));

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'content-addressed-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const link = path.join(temp.root, 'objects', 'sha256', 'aa', 'bb');
  try {
    await fs.promises.mkdir(path.dirname(link), { recursive: true });
    await fs.promises.symlink(outside, link, 'dir');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM' || (error as NodeJS.ErrnoException).code === 'EACCES') {
      t.skip('platform does not support symlinks');
      return;
    }
    throw error;
  }
  await assert.rejects(store.resolve('objects/sha256/aa/bb/escape.png'), (error: unknown) => {
    assert(error instanceof ContentAddressedStoreError);
    assert.equal(error.code, 'PATH_ESCAPE');
    return true;
  });
});

test('cleans up temporary files when the final rename fails', async (t) => {
  const temp = createTempRoot();
  t.after(() => temp.close());
  const failingFs = {
    rename: async () => {
      throw Object.assign(new Error('simulated rename failure'), { code: 'EIO' });
    },
  };
  const store = new ContentAddressedStore(temp.root, { fs: failingFs });

  await assert.rejects(store.put(PNG, 'failure.png'), /simulated rename failure/);
  assert.deepEqual(await listFiles(temp.root), []);
});

async function listFiles(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function visit(directory: string): Promise<void> {
    let children: fs.Dirent[];
    try {
      children = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const child of children) {
      const childPath = path.join(directory, child.name);
      if (child.isDirectory()) await visit(childPath);
      else entries.push(path.relative(root, childPath));
    }
  }
  await visit(root);
  return entries.sort();
}
