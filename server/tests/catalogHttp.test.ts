import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CatalogRepository, CatalogStore } from '../src/catalog/catalogStore.js';
import { createDatabase } from '../src/db/database.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createBusinessServer } from '../src/http/server.js';

test('serves the catalog manifest and catalog files through read-only routes', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'catalog-http-'));
  const database = createDatabase(':memory:');
  const catalogRoot = path.join(root, 'catalog');
  await mkdir(path.join(catalogRoot, 'data'), { recursive: true });
  await writeFile(path.join(catalogRoot, 'manifest.json'), JSON.stringify({
    format: 'ai-pose-gallery.catalog',
    version: 1,
    release: 'http-test',
    roots: ['data'],
  }));
  await writeFile(path.join(catalogRoot, 'data', 'example.json'), '{"id":"example"}');
  const server = createBusinessServer({
    database,
    contentStore: new ContentAddressedStore(path.join(root, 'user-assets')),
    catalog: new CatalogRepository(new CatalogStore(catalogRoot)),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    database.close();
    await rm(root, { recursive: true, force: true });
  });

  const manifest = await fetch(`${baseUrl}/api/catalog/manifest`);
  assert.equal(manifest.status, 200);
  assert.deepEqual(await manifest.json(), { data: {
    format: 'ai-pose-gallery.catalog',
    version: 1,
    release: 'http-test',
    roots: ['data'],
  } });

  const file = await fetch(`${baseUrl}/api/catalog/data/example.json`);
  assert.equal(file.status, 200);
  assert.equal(await file.text(), '{"id":"example"}');

  const traversal = await fetch(`${baseUrl}/api/catalog/data%2F..%2Fmanifest.json`);
  assert.equal(traversal.status, 400);
});
