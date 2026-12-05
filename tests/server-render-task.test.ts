import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createServerRenderTask,
  getServerRenderResult,
  publicGenerationSnapshot,
  persistedRenderReferences,
  renderTaskIdempotencyKey,
  reconcileServerRenderTask,
  ServerRenderApiUnavailableError,
  waitForServerRenderTask,
} from '../src/services/serverRenderTask'

const nativeFetch = globalThis.fetch

const snapshot = {
  recipe: { portrait: { 原图: 'data:image/png;base64,portrait' }, costume: null, pose: null },
  prompt: 'make a studio image',
  settings: { activeProvider: 'comfyui', comfyuiParams: { workflowJson: '{"1":{}}' } },
  models: { comfyui: { model: 'local', customModel: '' } },
} as const
const workflow = {
  '1': { class_type: 'SaveImage', inputs: { filename_prefix: 'studio' } },
}
const view = {
  task: {
    id: 'server-task-1',
    kind: 'render',
    status: 'queued',
    snapshot: {},
    idempotencyKey: 'render-123',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  job: null,
  results: [],
}

afterEach(() => {
  globalThis.fetch = nativeFetch
})

test('creates a stable idempotency key and removes secret fields from public snapshots', async () => {
  const withSecrets = { ...snapshot, settings: { ...snapshot.settings, apiKey: 'never-send', nested: { token: 'also-never-send', keep: 'yes' } } }
  const publicSnapshot = publicGenerationSnapshot(withSecrets)
  assert.deepEqual(publicSnapshot, {
    recipe: snapshot.recipe,
    prompt: snapshot.prompt,
    settings: { activeProvider: 'comfyui', comfyuiParams: { workflowJson: '{"1":{}}' }, nested: { keep: 'yes' } },
    models: snapshot.models,
  })
  const first = await renderTaskIdempotencyKey(publicSnapshot, workflow)
  const second = await renderTaskIdempotencyKey(publicSnapshot, workflow)
  assert.equal(first, second)
  assert.match(first, /^studio-render-[a-f0-9]{64}$/)
})

test('derives persisted business references and seed from the Studio snapshot and server recipe', () => {
  assert.deepEqual(persistedRenderReferences({
    prompt: 'prompt',
    recipe: {
      portrait: { assetId: 'asset-1' },
      costume: { wardrobeItemVersionId: 'wardrobe-version-1' },
      outfitVersionId: 'outfit-version-1',
    },
  }, { node: { inputs: { noise_seed: 12345 } } }), {
    assetId: 'asset-1',
    wardrobeItemVersionId: 'wardrobe-version-1',
    outfitVersionId: 'outfit-version-1',
    prompt: 'prompt',
    seed: 12345,
  })
})

test('creates one server recipe and task with ordered public inputs and no browser secret', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    if (calls.length === 1) return new Response(JSON.stringify({ data: { id: 'recipe-1', name: 'studio', version: 1, recipe: {}, snapshot: {}, createdAt: 'now' } }), { status: 201 })
    return new Response(JSON.stringify({ data: view }), { status: 202 })
  }) as typeof fetch

  const result = await createServerRenderTask({
    name: 'studio',
    recipeVersion: 3,
    assetId: 'asset-portrait-1',
    wardrobeItemVersionId: 'wardrobe-version-1',
    outfitVersionId: 'outfit-version-1',
    prompt: 'make a studio image',
    seed: 12345,
    snapshot: { ...snapshot, recipe: { ...snapshot.recipe, portrait: { 原图: '/private/portrait.png', apiKey: 'never-send', id: 'portrait-1' }, costume: { id: 'costume-1' } } },
    workflow,
  })
  assert.deepEqual(result.taskView, view)
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.url, '/api/render/recipes')
  assert.equal(calls[1]?.url, '/api/render/tasks')
  const recipeBody = JSON.parse(String(calls[0]?.init?.body)) as { name: string; version: number; recipe: Record<string, unknown>; inputs: Array<Record<string, unknown>> }
  const taskBody = JSON.parse(String(calls[1]?.init?.body)) as Record<string, unknown>
  assert.match(recipeBody.name, /^studio-/)
  assert.equal(recipeBody.version, 3)
  assert.ok(Array.isArray(recipeBody.inputs))
  assert.ok(recipeBody.inputs.every((input, position) => typeof input.inputKind === 'string' && input.inputKind.length > 0 && input.position === position && 'snapshot' in input))
  assert.equal(taskBody.recipeVersion, 3)
  assert.equal(taskBody.assetId, 'asset-portrait-1')
  assert.equal(taskBody.wardrobeItemVersionId, 'wardrobe-version-1')
  assert.equal(taskBody.outfitVersionId, 'outfit-version-1')
  assert.equal(taskBody.prompt, 'make a studio image')
  assert.equal(taskBody.seed, 12345)
  assert.equal('workflow' in taskBody, false)
  assert.equal('inputs' in taskBody, false)
  assert.equal(JSON.stringify(recipeBody).includes('never-send'), false)
  assert.equal(JSON.stringify(recipeBody).includes('/private/'), false)
  assert.equal(String(calls[1]?.init?.body).includes('apiKey'), false)
  const taskHeaders = new Headers(calls[1]?.init?.headers)
  assert.equal(taskHeaders.get('idempotency-key'), result.idempotencyKey)
})

test('uses the same recipe identity when the same generation snapshot is replayed', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    if (String(input) === '/api/render/recipes') {
      const body = JSON.parse(String(init?.body)) as { name: string; version: number }
      return new Response(JSON.stringify({ data: { id: `recipe-${calls.length}`, name: body.name, version: body.version, recipe: {}, snapshot: {}, createdAt: 'now' } }), { status: 201 })
    }
    return new Response(JSON.stringify({ data: view }), { status: 202 })
  }) as typeof fetch

  await createServerRenderTask({ name: 'studio', snapshot, workflow })
  await createServerRenderTask({ name: 'studio', snapshot, workflow })
  const recipeRequests = calls.filter((call) => call.url === '/api/render/recipes')
  assert.equal(recipeRequests.length, 2)
  const first = JSON.parse(String(recipeRequests[0]?.init?.body)) as { name: string; version: number }
  const second = JSON.parse(String(recipeRequests[1]?.init?.body)) as { name: string; version: number }
  assert.deepEqual(second, first)
})

test('removes the polling abort listener after a normal delay', async () => {
  let addCount = 0
  let removeCount = 0
  const signal = {
    aborted: false,
    throwIfAborted() {},
    addEventListener() { addCount += 1 },
    removeEventListener() { removeCount += 1 },
  } as unknown as AbortSignal
  let call = 0
  globalThis.fetch = (async () => {
    call += 1
    const body = call === 1 ? view : { ...view, task: { ...view.task, status: 'succeeded' }, results: [{ id: 'result-1', taskId: 'server-task-1', comfyJobId: null, assetId: 'asset-1', outputKey: 'output.png', idempotencyKey: 'result-1', status: 'succeeded', snapshot: {}, createdAt: 'now' }] }
    return new Response(JSON.stringify({ data: body }), { status: 200 })
  }) as typeof fetch

  await waitForServerRenderTask('server-task-1', { signal, intervalMs: 0 })
  assert.equal(addCount, 1)
  assert.equal(removeCount, 1)
})

test('reconciles an existing task and maps a successful asset to the gallery URL', async () => {
  const success = { ...view, task: { ...view.task, status: 'succeeded' }, results: [{ id: 'result-1', taskId: 'server-task-1', comfyJobId: null, assetId: 'asset-1', outputKey: 'output.png', idempotencyKey: 'result-1', status: 'succeeded', snapshot: {}, createdAt: 'now' }] }
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ data: success }), { status: 200 })
  }) as typeof fetch

  const reconciled = await reconcileServerRenderTask('server-task-1', 'prompt-1', 'client-1')
  assert.deepEqual(reconciled, success)
  assert.equal(calls[0]?.url, '/api/render/tasks/server-task-1/reconcile')
  assert.equal(calls[0]?.init?.method, 'POST')
  assert.equal(calls[0]?.init?.body, JSON.stringify({ promptId: 'prompt-1', clientId: 'client-1' }))
  assert.deepEqual(getServerRenderResult(success), {
    imageUrl: '/api/assets/asset-1/content',
    modelUsed: 'ComfyUI 工作流',
    providerUsed: 'comfyui',
  })
})

test('classifies an unavailable business API as retryable without selecting direct ComfyUI', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: 'RENDER_UNAVAILABLE', message: 'unavailable' } }), { status: 503 })) as typeof fetch
  await assert.rejects(
    createServerRenderTask({ name: 'studio', snapshot, workflow }),
    (error: unknown) => error instanceof ServerRenderApiUnavailableError && /重试/.test(error.message),
  )
})

test('classifies a task endpoint outage as retryable business configuration failure', async () => {
  let calls = 0
  globalThis.fetch = (async () => {
    calls += 1
    if (calls === 1) return new Response(JSON.stringify({ data: { id: 'recipe-1', name: 'studio', version: 1, recipe: {}, snapshot: {}, createdAt: 'now' } }), { status: 201 })
    return new Response(JSON.stringify({ error: { code: 'CONFIGURATION_REQUIRED', message: 'business service unavailable' } }), { status: 503 })
  }) as typeof fetch
  await assert.rejects(
    createServerRenderTask({ name: 'studio', snapshot, workflow }),
    (error: unknown) => error instanceof ServerRenderApiUnavailableError && /重试/.test(error.message),
  )
})

test('does not retry task creation after an ambiguous network failure', async () => {
  let calls = 0
  globalThis.fetch = (async () => {
    calls += 1
    if (calls === 1) return new Response(JSON.stringify({ data: { id: 'recipe-1', name: 'studio', version: 1, recipe: {}, snapshot: {}, createdAt: 'now' } }), { status: 201 })
    throw new TypeError('network lost after request')
  }) as typeof fetch

  await assert.rejects(createServerRenderTask({ name: 'studio', snapshot, workflow }), /unknown/i)
  assert.equal(calls, 2)
})
