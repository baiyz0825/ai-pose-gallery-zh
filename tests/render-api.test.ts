import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  attachRenderPrompt,
  createRenderRecipe,
  createRenderTask,
  getRenderResults,
  getRenderTask,
  reconcileRenderTask,
  renderResultsQuery,
  renderTaskQuery,
} from '../src/api/render'

const nativeFetch = globalThis.fetch

const recipe = {
  id: 'recipe-1',
  name: 'look',
  version: 1,
  recipe: { prompt: 'frozen' },
  snapshot: { prompt: 'frozen' },
  createdAt: '2026-01-01T00:00:00.000Z',
}
const view = {
  task: {
    id: 'task-1',
    kind: 'render',
    status: 'queued',
    snapshot: { recipeId: 'recipe-1' },
    idempotencyKey: 'idem-1',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  job: {
    id: 'job-1',
    taskId: 'task-1',
    externalJobId: 'prompt-1',
    status: 'queued',
    workflow: { node: { class_type: 'SaveImage', inputs: {} } },
    snapshot: { recipeId: 'recipe-1' },
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  results: [],
}

afterEach(() => {
  globalThis.fetch = nativeFetch
})

test('uses render query keys and unwraps task and result envelopes', async () => {
  const calls: string[] = []
  globalThis.fetch = (async (input) => {
    calls.push(String(input))
    return new Response(JSON.stringify({ data: String(input).endsWith('/results') ? [{ id: 'result-1' }] : view }), { status: 200 })
  }) as typeof fetch

  assert.deepEqual(renderTaskQuery('task/1').queryKey, ['render', 'task', 'task/1'])
  assert.deepEqual(renderResultsQuery('task/1').queryKey, ['render', 'task', 'task/1', 'results'])
  assert.deepEqual(await getRenderTask('task/1'), view)
  assert.deepEqual(await getRenderResults('task/1'), [{ id: 'result-1' }])
  assert.deepEqual(calls, ['/api/render/tasks/task%2F1', '/api/render/tasks/task%2F1/results'])
})

test('creates a recipe with the server JSON envelope and no browser secrets', async () => {
  let call: { url: string; init?: RequestInit } | undefined
  globalThis.fetch = (async (input, init) => {
    call = { url: String(input), init }
    return new Response(JSON.stringify({ data: recipe }), { status: 201 })
  }) as typeof fetch

  const payload = { name: 'look', recipe: { prompt: 'frozen' }, inputs: [{ inputKind: 'reference', assetId: 'asset-1' }] }
  assert.deepEqual(await createRenderRecipe(payload), recipe)
  assert.equal(call?.url, '/api/render/recipes')
  assert.equal(call?.init?.method, 'POST')
  assert.equal(new Headers(call?.init?.headers).get('content-type'), 'application/json')
  assert.equal(call?.init?.body, JSON.stringify(payload))
  assert.equal(call?.init?.body?.toString().includes('apiKey'), false)
})

test('creates a task with an Idempotency-Key header and exact task body', async () => {
  let call: { url: string; init?: RequestInit } | undefined
  globalThis.fetch = (async (input, init) => {
    call = { url: String(input), init }
    return new Response(JSON.stringify({ data: view }), { status: 202 })
  }) as typeof fetch

  const payload = { recipeId: 'recipe-1', recipeVersion: 2, assetId: 'asset-1', wardrobeItemVersionId: 'wardrobe-version-1', outfitVersionId: 'outfit-version-1', prompt: 'look', seed: 123 }
  assert.deepEqual(await createRenderTask(payload, 'idem-1'), view)
  assert.equal(call?.url, '/api/render/tasks')
  assert.equal(call?.init?.method, 'POST')
  const headers = new Headers(call?.init?.headers)
  assert.equal(headers.get('content-type'), 'application/json')
  assert.equal(headers.get('idempotency-key'), 'idem-1')
  assert.equal(call?.init?.body, JSON.stringify(payload))
})

test('reconciles and attaches a prompt through the server reconcile endpoint', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ data: view }), { status: 200 })
  }) as typeof fetch

  await reconcileRenderTask('task/1')
  await attachRenderPrompt('task/1', 'prompt/1', 'client-1')
  assert.deepEqual(calls.map(({ url, init }) => ({
    url,
    method: init?.method,
    body: init?.body,
  })), [
    { url: '/api/render/tasks/task%2F1/reconcile', method: 'POST', body: undefined },
    { url: '/api/render/tasks/task%2F1/reconcile', method: 'POST', body: JSON.stringify({ promptId: 'prompt/1', clientId: 'client-1' }) },
  ])
})

test('preserves structured API errors for 409, 422, and 503 responses', async () => {
  for (const [status, code] of [[409, 'RENDER_UNKNOWN_SUBMISSION'], [422, 'RENDER_TERMINAL_FAILURE'], [503, 'RENDER_TEMPORARY']] as const) {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code, message: `failure-${status}`, detail: { retryable: status === 503 } } }), { status })) as typeof fetch
    await assert.rejects(
      getRenderTask('task-1'),
      (error: unknown) => error instanceof Error
        && error.message === `failure-${status}`
        && 'status' in error && error.status === status
        && 'code' in error && error.code === code
        && 'detail' in error && (error.detail as { retryable?: boolean }).retryable === (status === 503),
    )
  }
})

test('treats a successful empty response as undefined without parsing JSON', async () => {
  let textCalled = false
  const response = new Response(null, { status: 204 })
  response.text = async () => {
    textCalled = true
    throw new Error('empty responses must not be parsed')
  }
  globalThis.fetch = (async () => response) as typeof fetch
  const result = await reconcileRenderTask('task-1')
  assert.equal(result, undefined)
  assert.equal(textCalled, false)
})
