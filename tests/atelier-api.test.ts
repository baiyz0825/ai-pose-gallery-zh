import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import {
  createInspiration,
  deleteCalendarEntry,
  deleteInspiration,
  queryRecommendations,
  testEngineConnection,
  toggleReferenceFavorite,
  updateAppSettings,
  upsertCalendarEntry,
} from '../src/api/atelier'
import { createOutfit, deleteOutfit, patchOutfit } from '../src/api/outfits'
import { cancelRenderTask, getRenderQueue, listRenderTasks } from '../src/api/render'
import {
  analyzeWardrobeImport,
  commitWardrobeImport,
  createWardrobeCategory,
  deleteWardrobeCategory,
  getWardrobeHealth,
  patchWardrobeItem,
  restoreWardrobeItem,
  uploadAsset,
  wearWardrobeItem,
} from '../src/api/wardrobe'
import { clearReferenceAssetCache, resolveReferenceAssetId } from '../src/lib/referenceAssets'

const nativeFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = nativeFetch
  clearReferenceAssetCache()
})

test('uploads assets via FormData POST /api/assets with kind and source', async () => {
  let capturedUrl = ''
  let capturedMethod = ''
  let capturedBody: unknown
  globalThis.fetch = (async (input, init) => {
    capturedUrl = String(input)
    capturedMethod = init?.method ?? 'GET'
    capturedBody = init?.body
    return new Response(
      JSON.stringify({
        data: {
          id: 'asset-99',
          kind: 'wardrobe',
          source: 'outfit_composite',
          sha256: 'abc',
          mime: 'image/png',
          extension: 'png',
          byteSize: 4,
          width: 1024,
          height: 1280,
          metadataStatus: 'confirmed',
          createdAt: '2026-01-01T00:00:00.000Z',
          contentUrl: '/api/assets/asset-99/content',
        },
      }),
      { status: 201 },
    )
  }) as typeof fetch

  const asset = await uploadAsset(new Blob(['test'], { type: 'image/png' }), {
    kind: 'wardrobe',
    source: 'outfit_composite',
    filename: 'look.png',
  })
  assert.equal(capturedUrl, '/api/assets?kind=wardrobe&source=outfit_composite')
  assert.equal(capturedMethod, 'POST')
  assert.ok(capturedBody instanceof FormData)
  assert.equal(asset.id, 'asset-99')
})

test('calls ATELIER wardrobe category, patch, restore, wear, health and import endpoints', async () => {
  const calls: Array<{ url: string; method: string }> = []
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method })
    if (method === 'DELETE') return new Response(null, { status: 204 })
    if (url === '/api/wardrobe/import/commit') {
      return new Response(JSON.stringify({ data: { items: [{ id: 'item-new' }] } }), { status: 201 })
    }
    return new Response(JSON.stringify({ data: { id: 'ok', score: 88, sessionId: 'sess-1', drafts: [] } }), { status: 200 })
  }) as typeof fetch

  await createWardrobeCategory('围巾')
  await deleteWardrobeCategory('cat-1')
  await patchWardrobeItem('item-1', { favorite: true, wearStatus: '在洗' })
  await restoreWardrobeItem('item-1')
  await wearWardrobeItem('item-1')
  await getWardrobeHealth()
  await analyzeWardrobeImport(['a1', 'a2'])
  const committed = await commitWardrobeImport({
    sessionId: 'sess-1',
    items: [{ name: '围巾', category: '围巾', season: '冬季', assetId: 'a1' }],
  })

  assert.equal(committed.length, 1)
  assert.deepEqual(calls, [
    { url: '/api/wardrobe/categories', method: 'POST' },
    { url: '/api/wardrobe/categories/cat-1', method: 'DELETE' },
    { url: '/api/wardrobe/items/item-1', method: 'PATCH' },
    { url: '/api/wardrobe/items/item-1/restore', method: 'POST' },
    { url: '/api/wardrobe/items/item-1/wear', method: 'POST' },
    { url: '/api/wardrobe/health', method: 'GET' },
    { url: '/api/wardrobe/import/analyze', method: 'POST' },
    { url: '/api/wardrobe/import/commit', method: 'POST' },
  ])
})

test('calls ATELIER outfit, render queue/cancel, inspiration, calendar, references and settings endpoints', async () => {
  const calls: Array<{ url: string; method: string }> = []
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method })
    if (method === 'DELETE') return new Response(null, { status: 204 })
    return new Response(JSON.stringify({ data: { id: 'ok', online: true, ok: true } }), { status: 200 })
  }) as typeof fetch

  await createOutfit({ name: 'Look 1', members: [{ slot: '上衣', wardrobeItemVersionId: 'v1' }] })
  await patchOutfit('o1', { favorite: true })
  await deleteOutfit('o1')
  await listRenderTasks(10, 0)
  await getRenderQueue()
  await cancelRenderTask('t1')
  await createInspiration({ title: 'Insp 1', assetId: 'a1' })
  await deleteInspiration('i1')
  await upsertCalendarEntry('2026-12-06', { name: 'Today', itemIds: ['item-1'] })
  await deleteCalendarEntry('2026-12-06')
  await toggleReferenceFavorite('builtin:p1', 'poses')
  await updateAppSettings({ weeklyBudget: 40 })
  await testEngineConnection({ target: 'comfyui', endpoint: 'http://127.0.0.1:8188' })
  await queryRecommendations({ query: '通勤' })

  assert.deepEqual(calls, [
    { url: '/api/outfits', method: 'POST' },
    { url: '/api/outfits/o1', method: 'PATCH' },
    { url: '/api/outfits/o1', method: 'DELETE' },
    { url: '/api/render/tasks?limit=10&offset=0', method: 'GET' },
    { url: '/api/render/queue', method: 'GET' },
    { url: '/api/render/tasks/t1/cancel', method: 'POST' },
    { url: '/api/inspirations', method: 'POST' },
    { url: '/api/inspirations/i1', method: 'DELETE' },
    { url: '/api/calendar/2026-12-06', method: 'PUT' },
    { url: '/api/calendar/2026-12-06', method: 'DELETE' },
    { url: '/api/references/builtin%3Ap1/favorite', method: 'POST' },
    { url: '/api/settings', method: 'PUT' },
    { url: '/api/settings/test-connection', method: 'POST' },
    { url: '/api/recommendations/query', method: 'POST' },
  ])
})

test('resolveReferenceAssetId returns user assetId directly and uploads & caches builtin gallery images once', async () => {
  const userAssetId = await resolveReferenceAssetId({
    refKey: 'user:ref-1',
    assetId: 'asset-user-1',
  })
  assert.equal(userAssetId, 'asset-user-1')

  const calls: string[] = []
  globalThis.fetch = (async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.startsWith('/comfy/')) {
      return new Response(new Blob(['img'], { type: 'image/png' }), { status: 200 })
    }
    return new Response(JSON.stringify({ data: { id: 'asset-builtin-cached' } }), { status: 201 })
  }) as typeof fetch

  const first = await resolveReferenceAssetId({
    refKey: 'builtin:f71f980dde3',
    imageUrl: '/comfy/pose_character_atlas/image?library=portrait&id=f71f980dde3&kind=full',
  })
  const second = await resolveReferenceAssetId({
    refKey: 'builtin:f71f980dde3',
    imageUrl: '/comfy/pose_character_atlas/image?library=portrait&id=f71f980dde3&kind=full',
  })
  assert.equal(first, 'asset-builtin-cached')
  assert.equal(second, 'asset-builtin-cached')
  assert.equal(calls.length, 2)
  assert.equal(calls[1], '/api/assets?kind=reference&source=builtin_gallery')
})
