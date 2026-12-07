import type { OutfitScene } from '@/types/atelier'
import type { WardrobeCategoryRecord, WardrobeItem, WardrobeSeason } from '@/types/wardrobe'

export const CORE_ZH_CATEGORIES = [
  '外套',
  '上衣',
  '内搭',
  '下装',
  '连衣裙',
  '袜饰',
  '鞋履',
  '包袋',
  '帽子',
  '配饰',
] as const

export const LEGACY_TO_ZH_CATEGORY: Record<string, string> = {
  outerwear: '外套',
  upper: '上衣',
  top: '上衣',
  inner: '内搭',
  underwear: '内衣',
  lower: '下装',
  bottom: '下装',
  onepiece: '连衣裙',
  dress: '连衣裙',
  socks: '袜饰',
  shoes: '鞋履',
  bag: '包袋',
  hat: '帽子',
  accessory: '配饰',
  other: '其他',
}

export const ZH_TO_LEGACY_CATEGORY: Record<string, string> = {
  外套: 'outerwear',
  上衣: 'upper',
  内搭: 'inner',
  内衣: 'underwear',
  下装: 'lower',
  连衣裙: 'onepiece',
  袜饰: 'socks',
  鞋履: 'shoes',
  包袋: 'bag',
  帽子: 'hat',
  配饰: 'accessory',
  其他: 'other',
}

export function normalizeCategoryToZh(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return '其他'
  const lower = trimmed.toLowerCase()
  return LEGACY_TO_ZH_CATEGORY[lower] ?? trimmed
}

export function getWardrobeItemCategory(item: WardrobeItem): string {
  return normalizeCategoryToZh(item.currentVersion.category)
}

export function getWardrobeItemImage(item: WardrobeItem): string {
  return (
    item.currentVersion.cutoutContentUrl ||
    item.currentVersion.standardizedContentUrl ||
    item.currentVersion.assetContentUrl
  )
}

export function isItemArchived(item: WardrobeItem): boolean {
  return item.status === 'archived' || item.currentVersion.status === 'archived'
}

export function isItemIdle(item: WardrobeItem): boolean {
  return !isItemArchived(item) && typeof item.lastWornDays === 'number' && item.lastWornDays >= 90
}

export function getVisibleComposeCategories(
  backendCategories: WardrobeCategoryRecord[],
  wardrobe: WardrobeItem[],
): string[] {
  const activeItems = wardrobe.filter((item) => !isItemArchived(item))
  const itemCounts = new Map<string, number>()
  for (const item of activeItems) {
    const cat = getWardrobeItemCategory(item)
    itemCounts.set(cat, (itemCounts.get(cat) ?? 0) + 1)
  }

  const ordered: string[] = []
  const seen = new Set<string>()

  const pushUnique = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name)
      ordered.push(name)
    }
  }

  if (backendCategories.length > 0) {
    for (const c of backendCategories) {
      if ((c.name === '内衣' || c.name === '其他') && (itemCounts.get(c.name) ?? 0) === 0 && c.itemCount === 0) {
        continue
      }
      pushUnique(c.name)
    }
  } else {
    for (const c of CORE_ZH_CATEGORIES) pushUnique(c)
  }

  for (const cat of itemCounts.keys()) {
    pushUnique(cat)
  }

  return ordered
}

export type ToggleReason =
  | 'added'
  | 'replaced'
  | 'removed'
  | 'min_one'
  | 'dress_replaced_separates'
  | 'separates_replaced_dress'

export function applyOutfitItemToggle(
  prevIds: string[],
  targetItem: WardrobeItem,
  wardrobe: WardrobeItem[],
  options: { minOne?: boolean } = {},
): { nextIds: string[]; reason: ToggleReason } {
  const minOne = options.minOne ?? true
  if (prevIds.includes(targetItem.id)) {
    if (minOne && prevIds.length <= 1) {
      return { nextIds: prevIds, reason: 'min_one' }
    }
    return {
      nextIds: prevIds.filter((id) => id !== targetItem.id),
      reason: 'removed',
    }
  }

  const targetCat = getWardrobeItemCategory(targetItem)
  const itemById = new Map(wardrobe.map((item) => [item.id, item]))
  let replacedDress = false
  let replacedSeparates = false
  let replacedSameCat = false

  const nextIds = prevIds.filter((id) => {
    const existing = itemById.get(id)
    if (!existing) return false
    const existingCat = getWardrobeItemCategory(existing)
    if (targetCat === '连衣裙') {
      if (existingCat === '上衣' || existingCat === '下装' || existingCat === '连衣裙') {
        if (existingCat === '上衣' || existingCat === '下装') replacedSeparates = true
        replacedSameCat = true
        return false
      }
      return true
    }
    if (targetCat === '上衣' || targetCat === '下装') {
      if (existingCat === '连衣裙') {
        replacedDress = true
        return false
      }
      if (existingCat === targetCat) {
        replacedSameCat = true
        return false
      }
      return true
    }
    if (existingCat === targetCat) {
      replacedSameCat = true
      return false
    }
    return true
  })

  nextIds.push(targetItem.id)

  if (replacedSeparates) return { nextIds, reason: 'dress_replaced_separates' }
  if (replacedDress) return { nextIds, reason: 'separates_replaced_dress' }
  if (replacedSameCat) return { nextIds, reason: 'replaced' }
  return { nextIds, reason: 'added' }
}

export function computeSmartShuffle(
  wardrobe: WardrobeItem[],
  activeItems: WardrobeItem[],
  lockedIds: string[],
  randomFn: () => number = Math.random,
): string[] {
  const avail = wardrobe.filter((g) => !isItemArchived(g))
  if (avail.length === 0) return []
  const locked = activeItems.filter((i) => lockedIds.includes(i.id))
  const hasLockedDress = locked.some((i) => getWardrobeItemCategory(i) === '连衣裙')
  const hasLockedSeparates = locked.some((i) => {
    const cat = getWardrobeItemCategory(i)
    return cat === '上衣' || cat === '下装'
  })
  const hasAnyDress = avail.some((g) => getWardrobeItemCategory(g) === '连衣裙')

  const useDress = hasLockedDress || (!hasLockedSeparates && hasAnyDress && randomFn() < 0.25)

  const pickFor = (cat: string): string | undefined => {
    const l = locked.find((i) => getWardrobeItemCategory(i) === cat)
    if (l) return l.id
    const pool = avail.filter((g) => getWardrobeItemCategory(g) === cat)
    if (pool.length === 0) return undefined
    const current = activeItems.find((i) => getWardrobeItemCategory(i) === cat)?.id
    const diff = pool.length > 1 ? pool.filter((g) => g.id !== current) : pool
    return diff[Math.floor(randomFn() * diff.length)]?.id
  }

  const slotPlan = useDress
    ? ['外套', '连衣裙', '鞋履', '包袋', '配饰']
    : ['外套', '上衣', '下装', '鞋履', '包袋']

  const picked = slotPlan.map(pickFor).filter((id): id is string => Boolean(id))
  // Keep locked items from other categories too (hat, socks, inner, custom)
  for (const l of locked) {
    const cat = getWardrobeItemCategory(l)
    if (useDress && (cat === '上衣' || cat === '下装')) continue
    if (!useDress && cat === '连衣裙') continue
    if (!picked.includes(l.id)) picked.push(l.id)
  }

  const result = Array.from(new Set(picked))
  if (result.length === 0 && avail[0]) {
    return [avail[0].id]
  }
  return result
}

export function deriveOutfitMetadata(items: WardrobeItem[]): {
  tempRange: string
  styleTags: string[]
  season: WardrobeSeason
} {
  const hasOuter = items.some((i) => getWardrobeItemCategory(i) === '外套')
  const hasDress = items.some((i) => getWardrobeItemCategory(i) === '连衣裙')
  const tempRange = hasOuter ? '15°C – 22°C' : hasDress ? '20°C – 26°C' : '18°C – 25°C'
  const tagPool = Array.from(new Set(items.flatMap((i) => i.currentVersion.tags || []))).slice(0, 3)
  const seasons = items.map((i) => i.season).filter((s): s is WardrobeSeason => Boolean(s) && s !== '四季')
  const season: WardrobeSeason = seasons[0] ?? '春秋'
  return {
    tempRange,
    styleTags: tagPool.length > 0 ? tagPool : ['极简日常', '个人搭配'],
    season,
  }
}

export const OUTFIT_SCENES: OutfitScene[] = ['日常通勤', '约会出游', '周末休闲', '正式场合']
