import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../src/db/database.js';
import { ContentAddressedStore } from '../src/assets/contentAddressedStore.js';
import { ComfyClient } from '../src/render/comfyClient.js';
import { createBusinessServer } from '../src/http/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('render HTTP routes create, query, reconcile, and return results', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'render-http-'));
  const database = createDatabase(':memory:');
  let call = 0;
  const comfyClient = new ComfyClient({ baseUrl: 'http://comfy.test', fetch: async () => {
    call += 1;
    if (call === 1) return new Response(JSON.stringify({ prompt_id: 'http-prompt' }), { headers: { 'content-type': 'application/json' } });
    if (call === 2) return new Response(JSON.stringify({ 'http-prompt': { status: { status_str: 'success', completed: true }, outputs: { '1': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }), { headers: { 'content-type': 'application/json' } });
    return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  } });
  const server = createBusinessServer({ database, contentStore: new ContentAddressedStore(root), comfyClient });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const recipeResponse = await fetch(`${base}/api/render/recipes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'http-look', recipe: { prompt: 'frozen' }, inputs: [] }) });
    assert.equal(recipeResponse.status, 201);
    const recipe = (await recipeResponse.json() as any).data;
    const taskResponse = await fetch(`${base}/api/render/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': 'http-key' }, body: JSON.stringify({ recipeId: recipe.id, workflow: { '1': { class_type: 'SaveImage', inputs: {} } } }) });
    assert.equal(taskResponse.status, 201);
    const task = (await taskResponse.json() as any).data;
    const query = await fetch(`${base}/api/render/tasks/${task.task.id}`);
    assert.equal(query.status, 200);
    const reconciled = await fetch(`${base}/api/render/tasks/${task.task.id}/reconcile`, { method: 'POST' });
    assert.equal(reconciled.status, 200);
    assert.equal((await reconciled.json() as any).data.results.length, 1);
    const results = await fetch(`${base}/api/render/tasks/${task.task.id}/results`);
    assert.equal(results.status, 200);
    assert.equal((await results.json() as any).data.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
