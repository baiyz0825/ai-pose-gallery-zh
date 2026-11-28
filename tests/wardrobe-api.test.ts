import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  archiveWardrobeItem,
  createWardrobeItem,
  createWardrobeVersion,
  wardrobeAssetsQuery,
  wardrobeItemQuery,
  wardrobeItemsQuery,
} from '../src/api/wardrobe'

const nativeFetch = globalThis.fetch

test('uses distinct query keys for active and archived wardrobe lists', () => {
  assert.deepEqual(wardrobeItemsQuery().queryKey, ['wardrobe', 'items', { includeArchived: false }])
  assert.deepEqual(wardrobeItemsQuery(true).queryKey, ['wardrobe', 'items', { includeArchived: true }])
  assert.deepEqual(wardrobeItemQuery('item-1').queryKey, ['wardrobe', 'item', 'item-1'])
  assert.deepEqual(wardrobeAssetsQuery.queryKey, ['assets'])
})

afterEach(() => {
  globalThis.fetch = nativeFetch
})

test('unwraps successful wardrobe item and asset responses', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    if (String(input).startsWith('/api/wardrobe/items')) {
      return new Response(JSON.stringify({ data: [{ id: String(input).includes('includeArchived=true') ? 'archived-item-1' : 'item-1' }] }), { status: 200 })
    }
    return new Response(JSON.stringify({ data: [{ id: 'asset-1' }] }), { status: 200 })
  }) as typeof fetch

  assert.deepEqual(await wardrobeItemsQuery().queryFn!({} as never), [{ id: 'item-1' }])
  assert.deepEqual(await wardrobeItemsQuery(true).queryFn!({} as never), [{ id: 'archived-item-1' }])
  assert.deepEqual(await wardrobeAssetsQuery.queryFn!({} as never), [{ id: 'asset-1' }])
  assert.deepEqual(calls.map(({ url }) => url), ['/api/wardrobe/items', '/api/wardrobe/items?includeArchived=true', '/api/assets'])
})

test('throws the nested API error message', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: 'BROKEN', message: 'Wardrobe unavailable' } }), { status: 503 })) as typeof fetch

  await assert.rejects(
    wardrobeItemsQuery().queryFn!({} as never),
    (error: unknown) => error instanceof Error && error.message === 'Wardrobe unavailable',
  )
})

test('creates items and versions with JSON POST requests', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify({ data: { id: calls.length === 1 ? 'item-1' : 'item-1-v2' } }), { status: 201 })
  }) as typeof fetch

  const createPayload = {
    slug: 'blue-shirt',
    name: 'Blue shirt',
    category: 'upper' as const,
    tags: ['blue'],
    assetId: 'asset-1',
  }
  const versionPayload = { name: 'Blue shirt v2', attributes: null, assetId: 'asset-2' }
  assert.deepEqual(await createWardrobeItem(createPayload), { id: 'item-1' })
  assert.deepEqual(await createWardrobeVersion('item-1', versionPayload), { id: 'item-1-v2' })

  assert.deepEqual(calls.map(({ url, init }) => ({
    url,
    method: init?.method,
    contentType: new Headers(init?.headers).get('content-type'),
    body: init?.body,
  })), [
    {
      url: '/api/wardrobe/items',
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify(createPayload),
    },
    {
      url: '/api/wardrobe/items/item-1/versions',
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify(versionPayload),
    },
  ])
})

test('archives an item without parsing a 204 response body', async () => {
  let jsonCalled = false
  const response = new Response(null, { status: 204 })
  response.json = async () => {
    jsonCalled = true
    throw new Error('204 responses must not be parsed')
  }
  globalThis.fetch = (async (input, init) => {
    assert.equal(String(input), '/api/wardrobe/items/item-1')
    assert.equal(init?.method, 'DELETE')
    return response
  }) as typeof fetch

  await archiveWardrobeItem('item-1')
  assert.equal(jsonCalled, false)
})
