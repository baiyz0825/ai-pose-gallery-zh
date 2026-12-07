import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeMagazineLayout,
  computeMannequinLayout,
} from '../src/components/atelier/OutfitCollage'
import {
  applyOutfitItemToggle,
  computeSmartShuffle,
  deriveOutfitMetadata,
  getVisibleComposeCategories,
  getWardrobeItemImage,
  normalizeCategoryToZh,
} from '../src/lib/composeRules'
import {
  computeExportPlacements,
  OUTFIT_EXPORT_HEIGHT,
  OUTFIT_EXPORT_WIDTH,
} from '../src/lib/outfitCanvasExport'
import {
  aggregateOutfitMetaClient,
  buildGarmentZhPrompt,
  buildTryOnPromptClient,
  computeBmiSummary,
} from '../src/lib/garmentMeta'
import type { WardrobeCategoryRecord, WardrobeItem } from '../src/types/wardrobe'

const makeItem = (
  id: string,
  name: string,
  category: string,
  overrides: Partial<WardrobeItem> = {},
): WardrobeItem => ({
  id,
  slug: id,
  status: 'confirmed',
  season: '春秋',
  createdAt: '2026-01-01T00:00:00.000Z',
  currentVersion: {
    id: `${id}-v1`,
    version: 1,
    assetId: `${id}-asset`,
    assetContentUrl: `/api/assets/${id}-asset/content`,
    name,
    category,
    status: 'confirmed',
    tags: ['通勤', '极简'],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  ...overrides,
})

test('normalizes legacy English and Chinese categories consistently', () => {
  assert.equal(normalizeCategoryToZh('upper'), '上衣')
  assert.equal(normalizeCategoryToZh('onepiece'), '连衣裙')
  assert.equal(normalizeCategoryToZh('outerwear'), '外套')
  assert.equal(normalizeCategoryToZh('围巾'), '围巾')
  assert.equal(normalizeCategoryToZh(''), '其他')
})

test('filters empty underwear/other categories unless items exist and keeps custom categories', () => {
  const backendCats: WardrobeCategoryRecord[] = [
    { id: 'c1', name: '外套', legacyKey: 'outerwear', sortOrder: 10, isBuiltin: true, itemCount: 1 },
    { id: 'c2', name: '内衣', legacyKey: 'underwear', sortOrder: 35, isBuiltin: true, itemCount: 0 },
    { id: 'c3', name: '其他', legacyKey: 'other', sortOrder: 999, isBuiltin: true, itemCount: 0 },
    { id: 'c4', name: '围巾', legacyKey: null, sortOrder: 1000, isBuiltin: false, itemCount: 0 },
  ]
  const visibleEmpty = getVisibleComposeCategories(backendCats, [])
  assert.deepEqual(visibleEmpty, ['外套', '围巾'])

  const withOther = getVisibleComposeCategories(backendCats, [makeItem('x', 'Other', 'other')])
  assert.deepEqual(withOther, ['外套', '其他', '围巾'])
})

test('enforces 1-item-per-category replacement and dress vs upper/lower mutual exclusion', () => {
  const coat = makeItem('coat', '风衣', '外套')
  const top1 = makeItem('top1', '白衬衫', 'upper')
  const top2 = makeItem('top2', '针织衫', '上衣')
  const bottom = makeItem('bottom', '阔腿裤', 'lower')
  const dress = makeItem('dress', '红裙', 'onepiece')
  const bag = makeItem('bag', '托特包', '包袋')
  const wardrobe = [coat, top1, top2, bottom, dress, bag]

  // Same category replaces old item
  const r1 = applyOutfitItemToggle(['coat', 'top1', 'bottom'], top2, wardrobe)
  assert.equal(r1.reason, 'replaced')
  assert.deepEqual(r1.nextIds, ['coat', 'bottom', 'top2'])

  // Choosing dress removes both upper & lower
  const r2 = applyOutfitItemToggle(['coat', 'top1', 'bottom', 'bag'], dress, wardrobe)
  assert.equal(r2.reason, 'dress_replaced_separates')
  assert.deepEqual(r2.nextIds, ['coat', 'bag', 'dress'])

  // Choosing top removes dress
  const r3 = applyOutfitItemToggle(['coat', 'dress', 'bag'], top1, wardrobe)
  assert.equal(r3.reason, 'separates_replaced_dress')
  assert.deepEqual(r3.nextIds, ['coat', 'bag', 'top1'])

  // Cannot remove the last remaining item when minOne=true
  const r4 = applyOutfitItemToggle(['dress'], dress, wardrobe, { minOne: true })
  assert.equal(r4.reason, 'min_one')
  assert.deepEqual(r4.nextIds, ['dress'])

  // Can remove last item when minOne=false
  const r5 = applyOutfitItemToggle(['dress'], dress, wardrobe, { minOne: false })
  assert.equal(r5.reason, 'removed')
  assert.deepEqual(r5.nextIds, [])
})

test('smartShuffle preserves locked items and respects dress exclusion', () => {
  const coat = makeItem('coat', '风衣', '外套')
  const top = makeItem('top', '衬衫', '上衣')
  const bottom = makeItem('bottom', '长裤', '下装')
  const dress = makeItem('dress', '连衣裙', '连衣裙')
  const shoes = makeItem('shoes', '乐福鞋', '鞋履')
  const wardrobe = [coat, top, bottom, dress, shoes]

  // Locked dress forces dress mode and excludes top/bottom
  const shuffledDress = computeSmartShuffle(wardrobe, [dress, shoes], ['dress'], () => 0.9)
  assert.ok(shuffledDress.includes('dress'))
  assert.equal(shuffledDress.includes('top'), false)
  assert.equal(shuffledDress.includes('bottom'), false)

  // Locked top forces separates mode and excludes dress
  const shuffledSep = computeSmartShuffle(wardrobe, [top], ['top'], () => 0.1)
  assert.ok(shuffledSep.includes('top'))
  assert.equal(shuffledSep.includes('dress'), false)
})

test('derives outfit metadata and computes 1024x1280 canvas export placements sorted by z', () => {
  const coat = makeItem('coat', '风衣', '外套')
  const top = makeItem('top', '衬衫', '上衣')
  const bottom = makeItem('bottom', '长裤', '下装')
  const items = [coat, top, bottom]

  const meta = deriveOutfitMetadata(items)
  assert.equal(meta.tempRange, '15°C – 22°C')
  assert.deepEqual(meta.styleTags, ['通勤', '极简'])
  assert.equal(meta.season, '春秋')

  const manLayout = computeMannequinLayout(items)
  assert.ok(manLayout.coat.z > manLayout.top.z)
  assert.ok(manLayout.top.z > manLayout.bottom.z)

  const magLayout = computeMagazineLayout(items)
  assert.ok(magLayout.coat.x > magLayout.top.x)

  const placements = computeExportPlacements(items, { mode: 'mannequin' })
  assert.equal(placements.length, 3)
  assert.ok(placements[0]!.z <= placements[1]!.z && placements[1]!.z <= placements[2]!.z)
  const coatPlace = placements.find((p) => p.item.id === 'coat')!
  assert.equal(coatPlace.xPx, (manLayout.coat.x / 100) * OUTFIT_EXPORT_WIDTH)
  assert.equal(coatPlace.yPx, (manLayout.coat.y / 100) * OUTFIT_EXPORT_HEIGHT)
  assert.equal(coatPlace.widthPx, (manLayout.coat.scale / 100) * OUTFIT_EXPORT_WIDTH)
})

test('getWardrobeItemImage prefers cutout, then standardized white-bg, then original asset', () => {
  const base = makeItem('g1', '风衣', '外套')
  assert.equal(getWardrobeItemImage(base), '/api/assets/g1-asset/content')

  const withWhite = makeItem('g2', '风衣', '外套', {
    currentVersion: {
      ...base.currentVersion,
      standardizedAssetId: 'std-2',
      standardizedContentUrl: '/api/assets/std-2/content',
    },
  })
  assert.equal(getWardrobeItemImage(withWhite), '/api/assets/std-2/content')

  const withCutout = makeItem('g3', '风衣', '外套', {
    currentVersion: {
      ...base.currentVersion,
      cutoutAssetId: 'cut-3',
      cutoutContentUrl: '/api/assets/cut-3/content',
      standardizedAssetId: 'std-3',
      standardizedContentUrl: '/api/assets/std-3/content',
    },
  })
  assert.equal(getWardrobeItemImage(withCutout), '/api/assets/cut-3/content')
})

test('garmentMeta client aggregates multi-item layering, deduplicates zhPrompt, and builds personalized try-on prompt', () => {
  const prompt = buildGarmentZhPrompt({
    name: '卡其色风衣',
    category: '外套',
    colorName: '卡其色',
    material: '防水棉',
    fit: '宽松',
  })
  assert.equal(prompt.includes('卡其色卡其色'), false)
  assert.ok(prompt.includes('防水棉'))

  const items = [
    makeItem('c1', '白衬衫', '上衣', { colorHex: '#FAF9F6', material: '纯棉', attributes: { tempMin: 16, tempMax: 26, fit: '合身', formality: 3 } }),
    makeItem('c2', '卡其风衣', '外套', { colorHex: '#C5B097', material: '斜纹棉', attributes: { tempMin: 11, tempMax: 21, fit: '宽松', sleeveOrLength: '长款', weatherFlags: ['防风'] } }),
    makeItem('c3', '直筒长裤', '下装', { colorHex: '#2B3A4A', material: '羊毛', attributes: { tempMin: 10, tempMax: 24, fit: '修身', sleeveOrLength: '长款' } }),
  ]

  const meta = aggregateOutfitMetaClient(items)
  assert.ok(meta.weatherFlags.includes('防风'))
  assert.ok(meta.outfitPrompt.includes('外搭'))
  assert.ok(meta.outfitPrompt.includes('上身穿着'))

  const tryOn = buildTryOnPromptClient(items, {
    scene: '日常通勤',
    userProfile: { gender: '女', heightCm: 165, bodyType: '沙漏' },
  })
  assert.ok(tryOn.includes('165cm'))
  assert.ok(tryOn.includes('沙漏身材'))
  assert.ok(tryOn.includes('日常通勤'))

  const bmi = computeBmiSummary(160, 58)
  assert.equal(bmi.bmi, 22.7)
  assert.equal(bmi.label, '微肉匀称')

  const tryOnCustom = buildTryOnPromptClient(items, {
    scenePreset: '城市街拍',
    poseMode: 'dwpose',
    userProfile: {
      gender: '女',
      heightCm: 160,
      weightKg: 58,
      bodyType: '梨形',
      shoulderWidth: '窄肩',
      waistCurve: '收腰明显',
      legRatio: '长腿比例',
    },
  })
  assert.ok(tryOnCustom.includes('160cm'))
  assert.ok(tryOnCustom.includes('58kg'))
  assert.ok(tryOnCustom.includes('梨形身材'))
  assert.ok(tryOnCustom.includes('质感城市街头石板步道自然日光街拍氛围'))
  assert.ok(tryOnCustom.includes('彩色骨骼关键点'))
})
