import assert from 'node:assert/strict'
import test from 'node:test'
import type { Outfit } from '../src/api/outfits'
import { buildReferenceChoices, resolvePendingTryOnContext } from '../src/lib/tryOnHelpers'
import type { WardrobeItem } from '../src/types/wardrobe'

const item = (id: string, name: string): WardrobeItem => ({
  id,
  slug: id,
  status: 'confirmed',
  createdAt: '2026-01-01T00:00:00.000Z',
  currentVersion: {
    id: `${id}-v1`,
    version: 1,
    assetId: `${id}-asset`,
    assetContentUrl: `/api/assets/${id}-asset/content`,
    name,
    category: '上衣',
    status: 'confirmed',
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
})

const outfit = (id: string, versionId: string): Outfit => ({
  id,
  name: id,
  createdAt: '2026-01-01T00:00:00.000Z',
  currentVersion: {
    id: versionId,
    outfitId: id,
    version: 1,
    snapshot: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    members: [],
  },
})

test('resolvePendingTryOnContext never leaks sourceOutfitId onto explicit unsaved RAG/calendar looks', () => {
  const composeItem = item('compose-1', '衬衫')
  const ragItem = item('rag-1', '风衣')
  const calItem = item('cal-1', '西装')

  const baseState = {
    activeItems: [composeItem],
    activeWardrobe: [composeItem, ragItem, calItem],
    sourceOutfitId: 'outfit-compose',
    sourceOutfitVersionId: 'outfit-compose-v1',
    outfits: [outfit('outfit-compose', 'outfit-compose-v1'), outfit('outfit-other', 'outfit-other-v9')],
  }

  // 1. Triggered from /compose (no items/itemIds) -> inherits sourceOutfitId & sourceOutfitVersionId
  const fromCompose = resolvePendingTryOnContext(undefined, baseState)
  assert.deepEqual(fromCompose.items, [composeItem])
  assert.equal(fromCompose.outfitId, 'outfit-compose')
  assert.equal(fromCompose.outfitVersionId, 'outfit-compose-v1')

  // 2. Triggered from /inspiration RAG ({ items }) -> must NOT inherit compose's sourceOutfitId
  const fromRag = resolvePendingTryOnContext({ items: [ragItem] }, baseState)
  assert.deepEqual(fromRag.items, [ragItem])
  assert.equal(fromRag.outfitId, undefined)
  assert.equal(fromRag.outfitVersionId, undefined)

  // 3. Triggered from unsaved calendar entry ({ itemIds }) -> must NOT inherit compose's sourceOutfitId
  const fromCalendarUnsaved = resolvePendingTryOnContext({ itemIds: ['cal-1'] }, baseState)
  assert.deepEqual(fromCalendarUnsaved.items, [calItem])
  assert.equal(fromCalendarUnsaved.outfitId, undefined)
  assert.equal(fromCalendarUnsaved.outfitVersionId, undefined)

  // 4. Triggered with outfitId but without outfitVersionId -> resolves that outfit's currentVersion.id
  const fromSavedOutfitWithoutVer = resolvePendingTryOnContext(
    { itemIds: ['cal-1'], outfitId: 'outfit-other' },
    baseState,
  )
  assert.equal(fromSavedOutfitWithoutVer.outfitId, 'outfit-other')
  assert.equal(fromSavedOutfitWithoutVer.outfitVersionId, 'outfit-other-v9')

  // 5. Triggered with unknown outfitId and no outfitVersionId -> omits both instead of borrowing sourceOutfitVersionId
  const fromUnknownOutfit = resolvePendingTryOnContext(
    { itemIds: ['cal-1'], outfitId: 'outfit-missing' },
    baseState,
  )
  assert.equal(fromUnknownOutfit.outfitId, undefined)
  assert.equal(fromUnknownOutfit.outfitVersionId, undefined)

  // 6. Active preset costume from Compose -> resolves presetCostume without leaking sourceOutfitId
  const preset = {
    refKey: 'builtin:costume-1',
    id: 'costume-1',
    title: '法式风衣预置套装',
    imageUrl: '/costume-1.webp',
  }
  const fromActivePreset = resolvePendingTryOnContext(undefined, {
    ...baseState,
    activePresetCostume: preset,
  })
  assert.deepEqual(fromActivePreset.items, [])
  assert.equal(fromActivePreset.outfitId, undefined)
  assert.deepEqual(fromActivePreset.presetCostume, preset)

  // 7. Explicit itemIds override activePresetCostume cleanly
  const fromExplicitItemsWithPreset = resolvePendingTryOnContext(
    { itemIds: ['cal-1'] },
    { ...baseState, activePresetCostume: preset },
  )
  assert.deepEqual(fromExplicitItemsWithPreset.items, [calItem])
  assert.equal(fromExplicitItemsWithPreset.presetCostume, undefined)
})

test('buildReferenceChoices backfills both defaultRefKey and overrideRefKey beyond index 23', () => {
  const pool = Array.from({ length: 40 }, (_, idx) => ({ id: `ref-${idx}` }))
  const extraUnlocked = { id: 'nsfw-pose-99' }
  const fullPool = [...pool, extraUnlocked]

  const choices = buildReferenceChoices({
    userChoices: [],
    builtinPool: pool,
    overridePool: fullPool,
    mapBuiltin: (x) => ({ refKey: `builtin:${x.id}`, title: x.id, imageUrl: `/${x.id}.png` }),
    defaultRefKey: 'builtin:ref-30',
    overrideRefKey: 'builtin:nsfw-pose-99',
    limit: 24,
  })

  assert.ok(choices.some((c) => c.refKey === 'builtin:ref-30'))
  assert.ok(choices.some((c) => c.refKey === 'builtin:nsfw-pose-99'))
  assert.equal(
    choices.find((c) => c.refKey === 'builtin:nsfw-pose-99')?.refKey,
    'builtin:nsfw-pose-99',
  )
})
