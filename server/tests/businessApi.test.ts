import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { AssetsRepository } from '../src/db/repositories/assetsRepository.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { createBusinessServer } from '../src/http/server.js';

type Fixture = {
  baseUrl: string;
  server: ReturnType<typeof createBusinessServer>;
  database: ReturnType<typeof createDatabase>;
  store: ContentAddressedStore;
  assetId: string;
  close: () => Promise<void>;
};

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-api-'));
  const database = createDatabase(':memory:');
  const store = new ContentAddressedStore(root);
  const stored = await store.put(ONE_PIXEL_PNG, 'shirt.png');
  const asset = new AssetsRepository(database).create({
    kind: 'wardrobe',
    source: 'test',
    sha256: stored.sha256,
    mime: stored.mime,
    extension: stored.extension,
    byteSize: stored.byteSize,
    width: stored.width,
    height: stored.height,
    storageKey: stored.storageKey,
    metadataStatus: 'parsed',
  });
  const server = createBusinessServer({ database, contentStore: store });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    database,
    store,
    assetId: asset.id,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      database.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const f = await fixture();
  try {
    await run(f);
  } finally {
    await f.close();
  }
}

async function jsonRequest(baseUrl: string, route: string, init?: RequestInit): Promise<{ response: Response; body: any }> {
  const response = await fetch(`${baseUrl}${route}`, init);
  const text = await response.text();
  return { response, body: text ? JSON.parse(text) : undefined };
}

test('health and empty wardrobe list return the envelope contract', async () => {
  await withFixture(async ({ baseUrl }) => {
    const health = await jsonRequest(baseUrl, '/healthz');
    assert.equal(health.response.status, 200);
    assert.deepEqual(health.body, { data: { status: 'ok' } });

    const items = await jsonRequest(baseUrl, '/api/wardrobe/items');
    assert.equal(items.response.status, 200);
    assert.deepEqual(items.body, { data: [] });
  });
});

test('wardrobe list defaults to active items and includes archived items explicitly', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'archivable', name: 'Archivable', category: 'upper', assetId }),
    });
    const archived = await fetch(`${baseUrl}/api/wardrobe/items/${created.body.data.id}`, { method: 'DELETE' });
    assert.equal(archived.status, 204);

    const activeOnly = await jsonRequest(baseUrl, '/api/wardrobe/items');
    assert.equal(activeOnly.response.status, 200);
    assert.deepEqual(activeOnly.body, { data: [] });

    const withArchived = await jsonRequest(baseUrl, '/api/wardrobe/items?includeArchived=true');
    assert.equal(withArchived.response.status, 200);
    assert.equal(withArchived.body.data.length, 1);
    assert.equal(withArchived.body.data[0].status, 'archived');
  });
});

test('asset summaries and content endpoint never expose an absolute path', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const list = await jsonRequest(baseUrl, '/api/assets');
    assert.equal(list.response.status, 200);
    assert.equal(list.body.data[0].id, assetId);
    assert.equal(typeof list.body.data[0].contentUrl, 'string');
    assert.equal(JSON.stringify(list.body).includes(process.cwd()), false);

    const detail = await jsonRequest(baseUrl, `/api/assets/${assetId}`);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.body.data.id, assetId);
    assert.equal('storageKey' in detail.body.data, false);
    assert.equal(JSON.stringify(detail.body).includes(process.cwd()), false);

    const content = await fetch(`${baseUrl}/api/assets/${assetId}/content`);
    assert.equal(content.status, 200);
    assert.equal(content.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await content.arrayBuffer()), ONE_PIXEL_PNG);
  });
});

test('creates an item with frozen version one snapshot and rejects unknown assets', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const missing = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'missing', name: 'Missing', category: 'upper', assetId: 'missing-asset' }),
    });
    assert.equal(missing.response.status, 422);

    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: 'blue-shirt', name: ' Blue Shirt ', category: 'upper', tags: [' summer ', 'summer'],
        attributes: { material: 'cotton', nested: [1, true] }, assetId,
      }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.data.slug, 'blue-shirt');
    assert.equal(created.body.data.currentVersion.version, 1);
    assert.equal(created.body.data.currentVersion.name, 'Blue Shirt');
    assert.deepEqual(created.body.data.currentVersion.tags, ['summer']);
    assert.equal(created.body.data.currentVersion.assetId, assetId);
    assert.match(created.body.data.currentVersion.assetContentUrl, /\/api\/assets\/.+\/content$/);
    assert.equal(JSON.stringify(created.body).includes(process.cwd()), false);

    const duplicate = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'blue-shirt', name: 'Again', category: 'upper', assetId }),
    });
    assert.equal(duplicate.response.status, 409);
  });
});

test('item versions increment and preserve the old snapshot', async () => {
  await withFixture(async ({ baseUrl, assetId, database }) => {
    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'versioned', name: 'First', category: 'upper', tags: ['summer'], assetId }),
    });
    const id = created.body.data.id;
    const next = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}/versions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Second', category: 'outerwear', assetId }),
    });
    assert.equal(next.response.status, 201);
    assert.equal(next.body.data.currentVersion.version, 2);
    assert.equal(next.body.data.currentVersion.name, 'Second');

    const detail = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}`);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.body.data.currentVersion.version, 2);
    assert.equal(detail.body.data.currentVersion.category, 'outerwear');

    const versions = database.prepare(
      'SELECT version, asset_id, snapshot_json FROM wardrobe_item_versions WHERE wardrobe_item_id = ? ORDER BY version',
    ).all(id) as Array<{ version: number; asset_id: string; snapshot_json: string }>;
    assert.equal(versions.length, 2);
    assert.deepEqual(JSON.parse(versions[0].snapshot_json), {
      name: 'First', category: 'upper', status: 'draft', tags: ['summer'], assetId,
    });
    assert.deepEqual(JSON.parse(versions[1].snapshot_json), {
      name: 'Second', category: 'outerwear', status: 'draft', tags: ['summer'], assetId,
    });
    assert.equal(versions[0].asset_id, assetId);
    assert.equal(versions[1].asset_id, assetId);

    database.prepare('UPDATE asset_objects SET sha256 = ? WHERE id = ?').run('f'.repeat(64), assetId);
    const afterAssetMutation = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}`);
    assert.equal(afterAssetMutation.body.data.currentVersion.name, 'Second');
    assert.equal(afterAssetMutation.body.data.currentVersion.category, 'outerwear');
    assert.equal(afterAssetMutation.body.data.currentVersion.assetId, assetId);
  });
});

test('item versions accept null attributes to clear the previous value', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'clear-attributes', name: 'Clear attributes', category: 'upper', assetId, attributes: { color: 'blue' } }),
    });
    const id = created.body.data.id;

    const cleared = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}/versions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attributes: null }),
    });
    assert.equal(cleared.response.status, 201);
    assert.equal(cleared.body.data.currentVersion.attributes, null);
  });
});

test('creating an item rolls back when its first version cannot be written', async () => {
  await withFixture(async ({ baseUrl, assetId, database }) => {
    database.exec(`
      CREATE TRIGGER fail_wardrobe_version_insert
      BEFORE INSERT ON wardrobe_item_versions
      BEGIN
        SELECT RAISE(ABORT, 'forced version insert failure');
      END;
    `);

    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'rolled-back', name: 'Rollback', category: 'upper', assetId }),
    });

    assert.equal(created.response.status, 500);
    const remaining = database.prepare('SELECT COUNT(*) AS count FROM wardrobe_items WHERE slug = ?').get('rolled-back') as { count: number };
    assert.equal(remaining.count, 0);
  });
});

test('missing wardrobe assets return data unavailable for detail and list', async () => {
  await withFixture(async ({ baseUrl, assetId, database }) => {
    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'deleted-asset', name: 'Deleted asset', category: 'upper', assetId }),
    });
    const id = created.body.data.id;
    database.prepare('DELETE FROM asset_objects WHERE id = ?').run(assetId);

    const detail = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}`);
    assert.equal(detail.response.status, 503);
    assert.deepEqual(detail.body.error, {
      code: 'WARDROBE_DATA_UNAVAILABLE', message: 'Wardrobe data is unavailable',
    });
    assert.equal(JSON.stringify(detail.body).includes('assetId:null'), false);
    assert.equal(JSON.stringify(detail.body).includes('/null/content'), false);

    const list = await jsonRequest(baseUrl, '/api/wardrobe/items');
    assert.equal(list.response.status, 503);
    assert.deepEqual(list.body.error, {
      code: 'WARDROBE_DATA_UNAVAILABLE', message: 'Wardrobe data is unavailable',
    });
  });
});

test('invalid persisted snapshot fields return data unavailable', async () => {
  await withFixture(async ({ baseUrl, assetId, database }) => {
    const fields: Array<[string, string]> = [
      ['name', JSON.stringify({ category: 'upper', status: 'draft', tags: [], assetId })],
      ['category', JSON.stringify({ name: 'Shirt', status: 'draft', tags: [], assetId, category: 42 })],
      ['status', JSON.stringify({ name: 'Shirt', category: 'upper', tags: [], assetId, status: false })],
      ['tags', JSON.stringify({ name: 'Shirt', category: 'upper', status: 'draft', assetId, tags: 'summer' })],
      ['assetId', JSON.stringify({ name: 'Shirt', category: 'upper', status: 'draft', tags: [], assetId: null })],
    ];

    for (const [field, snapshot] of fields) {
      const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: `invalid-${field.toLowerCase()}`, name: 'Shirt', category: 'upper', assetId }),
      });
      assert.equal(created.response.status, 201, `${field}: ${JSON.stringify(created.body)}`);
      const id = created.body.data.id;
      database.prepare('UPDATE wardrobe_item_versions SET snapshot_json = ? WHERE wardrobe_item_id = ?').run(snapshot, id);

      const detail = await jsonRequest(baseUrl, `/api/wardrobe/items/${id}`);
      assert.equal(detail.response.status, 503, field);
      assert.deepEqual(detail.body.error, {
        code: 'WARDROBE_DATA_UNAVAILABLE', message: 'Wardrobe data is unavailable',
      }, field);
    }
  });
});

test('attributes preserve an own __proto__ key and its value', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: 'proto-key', name: 'Proto key', category: 'upper', assetId,
        attributes: JSON.parse('{"__proto__":{"polluted":true},"nested":{"value":1}}'),
      }),
    });

    assert.equal(created.response.status, 201);
    const expectedAttributes = JSON.parse('{"__proto__":{"polluted":true},"nested":{"value":1}}');
    assert.deepEqual(created.body.data.currentVersion.attributes, expectedAttributes);
    assert.equal(Object.prototype.hasOwnProperty.call(created.body.data.currentVersion.attributes, '__proto__'), true);
    assert.deepEqual(Object.getPrototypeOf(created.body.data.currentVersion.attributes), Object.prototype);
  });
});

test('unknown item, malformed JSON, oversized JSON, and archived delete have stable statuses', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const missing = await jsonRequest(baseUrl, '/api/wardrobe/items/no-such');
    assert.equal(missing.response.status, 404);

    const malformed = await fetch(`${baseUrl}/api/wardrobe/items`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad',
    });
    assert.equal(malformed.status, 400);

    const oversized = await fetch(`${baseUrl}/api/wardrobe/items`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(1024 * 1024) }),
    });
    assert.equal(oversized.status, 413);

    const created = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'deletable', name: 'Delete me', category: 'upper', assetId }),
    });
    const deleted = await fetch(`${baseUrl}/api/wardrobe/items/${created.body.data.id}`, { method: 'DELETE' });
    assert.equal(deleted.status, 204);
    const after = await jsonRequest(baseUrl, `/api/wardrobe/items/${created.body.data.id}`);
    assert.equal(after.response.status, 404);
    const again = await fetch(`${baseUrl}/api/wardrobe/items/${created.body.data.id}`, { method: 'DELETE' });
    assert.equal(again.status, 404);
  });
});

test('creates outfit versions with persisted wardrobe members and returns stable envelopes', async () => {
  await withFixture(async ({ baseUrl, assetId, database }) => {
    const wardrobe = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'outfit-top', name: 'Top', category: 'upper', assetId }),
    });
    const wardrobeVersionId = wardrobe.body.data.currentVersion.id;

    const created = await jsonRequest(baseUrl, '/api/outfits', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Everyday look', members: [{ slot: 'top', wardrobeItemVersionId: wardrobeVersionId }] }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.data.name, 'Everyday look');
    assert.equal(created.body.data.currentVersion.version, 1);
    assert.deepEqual(created.body.data.currentVersion.members.map((member: any) => ({
      slot: member.slot,
      wardrobeItemVersionId: member.wardrobeItemVersionId,
    })), [{ slot: 'top', wardrobeItemVersionId: wardrobeVersionId }]);

    const next = await jsonRequest(baseUrl, `/api/outfits/${created.body.data.id}/versions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ members: [{ slot: 'top', wardrobeItemVersionId: wardrobeVersionId }] }),
    });
    assert.equal(next.response.status, 201);
    assert.equal(next.body.data.currentVersion.version, 2);
    const versions = await jsonRequest(baseUrl, `/api/outfits/${created.body.data.id}/versions`);
    assert.equal(versions.response.status, 200);
    assert.deepEqual(versions.body.data.map((version: any) => version.version), [1, 2]);

    const listed = await jsonRequest(baseUrl, '/api/outfits');
    assert.equal(listed.response.status, 200);
    assert.equal(listed.body.data.length, 1);
    assert.equal(listed.body.data[0].currentVersion.members[0].snapshot.name, 'Top');
    const rows = database.prepare('SELECT version, snapshot_json FROM outfit_versions ORDER BY version').all() as Array<{ version: number; snapshot_json: string }>;
    assert.deepEqual(rows.map((row) => row.version), [1, 2]);
    assert.equal(JSON.parse(rows[0].snapshot_json).members[0].wardrobeItemVersionId, wardrobeVersionId);
  });
});

test('rejects invalid outfit members and archived wardrobe versions', async () => {
  await withFixture(async ({ baseUrl, assetId }) => {
    const invalid = await jsonRequest(baseUrl, '/api/outfits', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Broken', members: [{ slot: 'top', wardrobeItemVersionId: 'missing' }] }),
    });
    assert.equal(invalid.response.status, 422);
    assert.equal(invalid.body.error.code, 'OUTFIT_WARDROBE_VERSION_NOT_FOUND');

    const wardrobe = await jsonRequest(baseUrl, '/api/wardrobe/items', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'archived-outfit-item', name: 'Top', category: 'upper', assetId }),
    });
    const wardrobeId = wardrobe.body.data.id;
    const versionId = wardrobe.body.data.currentVersion.id;
    await fetch(`${baseUrl}/api/wardrobe/items/${wardrobeId}`, { method: 'DELETE' });
    const archived = await jsonRequest(baseUrl, '/api/outfits', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Archived', members: [{ slot: 'top', wardrobeItemVersionId: versionId }] }),
    });
    assert.equal(archived.response.status, 422);
    assert.equal(archived.body.error.code, 'OUTFIT_WARDROBE_ARCHIVED');
  });
});

test('lists persisted pose and action metadata through the business envelope', async () => {
  await withFixture(async ({ baseUrl, database, assetId }) => {
    database.prepare('INSERT INTO builtin_records (id, kind, source_key, asset_id, metadata_json) VALUES (?, ?, ?, ?, ?)').run(
      'pose-record', 'pose', 'pose-1', assetId, JSON.stringify({ name: 'A-pose', angle: 'front' }),
    );
    database.prepare('INSERT INTO builtin_records (id, kind, source_key, asset_id, metadata_json) VALUES (?, ?, ?, ?, ?)').run(
      'action-record', 'action', 'action-1', null, JSON.stringify({ name: 'Walk' }),
    );
    const pose = await jsonRequest(baseUrl, '/api/metadata/pose');
    assert.equal(pose.response.status, 200);
    assert.deepEqual(pose.body, { data: [{ id: 'pose-record', kind: 'pose', sourceKey: 'pose-1', assetId, metadata: { name: 'A-pose', angle: 'front' } }] });
    const actions = await jsonRequest(baseUrl, '/api/metadata/action');
    assert.equal(actions.response.status, 200);
    assert.deepEqual(actions.body.data[0], { id: 'action-record', kind: 'action', sourceKey: 'action-1', assetId: null, metadata: { name: 'Walk' } });
    const invalid = await jsonRequest(baseUrl, '/api/metadata/costume');
    assert.equal(invalid.response.status, 404);
  });
});
