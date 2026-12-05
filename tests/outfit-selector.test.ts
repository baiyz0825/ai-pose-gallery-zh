import assert from 'node:assert/strict'
import test from 'node:test'
import { getOutfitVersions, listOutfits } from '../src/api/outfits'
import { selectOutfitVersion } from '../src/store/outfitSelection'

test('lists persisted outfits from the business data envelope', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    assert.equal(String(input), '/api/outfits')
    return new Response(JSON.stringify({ data: [{ id: 'outfit-1', name: 'Everyday', createdAt: 'now', currentVersion: { id: 'version-1', outfitId: 'outfit-1', version: 1, snapshot: {}, createdAt: 'now', members: [] } }] }), { status: 200 })
  }
  try {
    assert.deepEqual(await listOutfits(), [{ id: 'outfit-1', name: 'Everyday', createdAt: 'now', currentVersion: { id: 'version-1', outfitId: 'outfit-1', version: 1, snapshot: {}, createdAt: 'now', members: [] } }])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('loads versions for one persisted outfit', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    assert.equal(String(input), '/api/outfits/outfit-1/versions')
    return new Response(JSON.stringify({ data: [{ id: 'version-2', outfitId: 'outfit-1', version: 2, snapshot: {}, createdAt: 'now', members: [{ id: 'member-1', slot: 'top', wardrobeItemVersionId: 'wardrobe-version-1', snapshot: {}, createdAt: 'now' }] }] }), { status: 200 })
  }
  try {
    const versions = await getOutfitVersions('outfit-1')
    assert.equal(versions?.[0]?.id, 'version-2')
    assert.equal(versions?.[0]?.members[0]?.wardrobeItemVersionId, 'wardrobe-version-1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('stores selected Outfit and first member wardrobe references in the recipe', () => {
  const recipe = selectOutfitVersion({ portrait: null, costume: null, pose: null }, {
    id: 'version-2', outfitId: 'outfit-1', version: 2, snapshot: {}, createdAt: 'now',
    members: [{ id: 'member-1', slot: 'top', wardrobeItemVersionId: 'wardrobe-version-1', snapshot: {}, createdAt: 'now' }],
  })
  assert.equal(recipe.outfitVersionId, 'version-2')
  assert.equal(recipe.wardrobeItemVersionId, 'wardrobe-version-1')
})

test('clearing an Outfit selection removes only its persisted references', () => {
  const recipe = selectOutfitVersion({ portrait: null, costume: null, pose: null, outfitVersionId: 'old-outfit', wardrobeItemVersionId: 'old-wardrobe' }, null)
  assert.equal(recipe.outfitVersionId, undefined)
  assert.equal(recipe.wardrobeItemVersionId, undefined)
})
