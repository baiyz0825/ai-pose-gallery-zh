import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  archiveWardrobeItem,
  wardrobeAssetsQuery,
  wardrobeItemsQuery,
} from '../src/api/wardrobe'

const nativeFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = nativeFetch
})

test('unwraps successful wardrobe item and asset responses', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), init })
    if (String(input) === '/api/wardrobe/items') {
      return new Response(JSON.stringify({ data: [{ id: 'item-1' }] }), { status: 200 })
    }
    return new Response(JSON.stringify({ data: [{ id: 'asset-1' }] }), { status: 200 })
  }) as typeof fetch

  assert.deepEqual(await wardrobeItemsQuery.queryFn!({} as never), [{ id: 'item-1' }])
  assert.deepEqual(await wardrobeAssetsQuery.queryFn!({} as never), [{ id: 'asset-1' }])
  assert.deepEqual(calls.map(({ url }) => url), ['/api/wardrobe/items', '/api/assets'])
})

test('throws the nested API error message', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: 'BROKEN', message: 'Wardrobe unavailable' } }), { status: 503 })) as typeof fetch

  await assert.rejects(
    wardrobeItemsQuery.queryFn!({} as never),
    (error: unknown) => error instanceof Error && error.message === 'Wardrobe unavailable',
  )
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
