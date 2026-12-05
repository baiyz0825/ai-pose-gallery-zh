import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CatalogRepository, CatalogStore, CatalogStoreError } from '../src/catalog/catalogStore.js';

const MANIFEST = JSON.stringify({
  format: 'ai-pose-gallery.catalog',
  version: 1,
  release: 'test-release',
  roots: ['data', 'img'],
});

async function fixture(): Promise<{ root: string; repository: CatalogRepository }> {
  const root = await mkdtemp(path.join(tmpdir(), 'catalog-store-'));
  await mkdir(path.join(root, 'data'), { recursive: true });
  await writeFile(path.join(root, 'manifest.json'), MANIFEST);
  await writeFile(path.join(root, 'data', 'example.json'), JSON.stringify({ id: 'example' }));
  return { root, repository: new CatalogRepository(new CatalogStore(root)) };
}

test('reads and validates an immutable catalog manifest and catalog JSON', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));

  const manifest = await f.repository.manifest();
  assert.deepEqual(manifest, {
    format: 'ai-pose-gallery.catalog',
    version: 1,
    release: 'test-release',
    roots: ['data', 'img'],
  });
  assert.equal(Object.isFrozen(manifest), true);
  assert.deepEqual(await f.repository.readJson<{ id: string }>('data/example.json'), { id: 'example' });
});

test('rejects traversal, absolute paths, unlisted roots, and symlink escapes', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const outside = path.join(f.root, '..', 'catalog-outside.txt');
  await writeFile(outside, 'outside');
  await symlink(outside, path.join(f.root, 'data', 'escape.txt'));
  t.after(() => rm(outside, { force: true }));

  for (const unsafe of ['../manifest.json', '/etc/passwd', 'data/../manifest.json', 'data\\example.json', 'secret.txt']) {
    await assert.rejects(() => f.repository.read(unsafe), (error: unknown) => {
      assert(error instanceof CatalogStoreError);
      assert.equal(error.code, unsafe === 'secret.txt' ? 'INVALID_PATH' : 'INVALID_PATH');
      return true;
    });
  }
  await assert.rejects(() => f.repository.read('data/escape.txt'), (error: unknown) => {
    assert(error instanceof CatalogStoreError);
    assert.equal(error.code, 'PATH_ESCAPE');
    return true;
  });
});

test('fails readiness when the manifest is malformed', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'catalog-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ version: 1 }));

  await assert.rejects(() => new CatalogStore(root).assertReady(), (error: unknown) => {
    assert(error instanceof CatalogStoreError);
    assert.equal(error.code, 'INVALID_MANIFEST');
    return true;
  });
});
