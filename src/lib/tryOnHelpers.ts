import type { Outfit } from '@/api/outfits'
import { parseRefKey } from '@/lib/referenceAssets'
import type { UserReferenceItem } from '@/types/atelier'
import type { WardrobeItem } from '@/types/wardrobe'

export interface ResolvedReferenceSummary {
  refKey: string
  title: string
  imageUrl: string
  assetId?: string
  userReference?: UserReferenceItem
}

export interface ActivePresetCostume {
  refKey: string
  id: string
  title: string
  category?: string
  imageUrl: string
  thumbUrl?: string
  prompt?: string
  tags?: string[]
  assetId?: string
}

export interface PendingTryOnContext {
  items: WardrobeItem[]
  outfitId?: string
  outfitVersionId?: string
  presetCostume?: ActivePresetCostume
}

export interface RequestTryOnOptions {
  items?: WardrobeItem[]
  itemIds?: string[]
  outfitId?: string
  outfitVersionId?: string
  presetCostume?: ActivePresetCostume
}

/**
 * Resolves the target items and outfit linkage for a Try-On confirmation or submission.
 * - When explicit `items` or `itemIds` are provided (e.g. from /inspiration, /wardrobe outfit detail,
 *   or /poses), we NEVER inherit `/compose`'s `sourceOutfitId`/`sourceOutfitVersionId`.
 * - When `options.outfitId` is supplied without `options.outfitVersionId`, we resolve the
 *   outfit's `currentVersion.id` from `outfits` (or omit both if unresolved).
 * - Only when neither `items` nor `itemIds` is provided (triggered directly from /compose)
 *   do we inherit `current.sourceOutfitId` / `current.sourceOutfitVersionId`.
 */
export function resolvePendingTryOnContext(
  options: RequestTryOnOptions | undefined,
  current: {
    activeItems: WardrobeItem[]
    activeWardrobe: WardrobeItem[]
    sourceOutfitId?: string
    sourceOutfitVersionId?: string
    activePresetCostume?: ActivePresetCostume | null
    outfits: Outfit[]
  },
): PendingTryOnContext {
  if (options?.presetCostume) {
    return {
      items: [],
      outfitId: undefined,
      outfitVersionId: undefined,
      presetCostume: options.presetCostume,
    }
  }

  const hasExplicitLook = options?.items !== undefined || options?.itemIds !== undefined
  if (!hasExplicitLook && !options?.outfitId && current.activePresetCostume) {
    return {
      items: [],
      outfitId: undefined,
      outfitVersionId: undefined,
      presetCostume: current.activePresetCostume,
    }
  }

  let items: WardrobeItem[]
  if (options?.items !== undefined) {
    items = options.items
  } else if (options?.itemIds !== undefined) {
    const byId = new Map(current.activeWardrobe.map((w) => [w.id, w]))
    items = options.itemIds
      .map((id) => byId.get(id))
      .filter((g): g is WardrobeItem => Boolean(g))
  } else {
    items = current.activeItems
  }

  const rawOutfitId = hasExplicitLook
    ? options?.outfitId
    : (options?.outfitId ?? current.sourceOutfitId)

  if (!rawOutfitId) {
    return {
      items,
      outfitId: undefined,
      outfitVersionId: undefined,
    }
  }

  const rawVersionId = hasExplicitLook
    ? (options?.outfitVersionId ??
      current.outfits.find((o) => o.id === rawOutfitId)?.currentVersion?.id)
    : options?.outfitId && options.outfitId !== current.sourceOutfitId
      ? (options.outfitVersionId ??
        current.outfits.find((o) => o.id === rawOutfitId)?.currentVersion?.id)
      : (options?.outfitVersionId ??
        current.sourceOutfitVersionId ??
        current.outfits.find((o) => o.id === rawOutfitId)?.currentVersion?.id)

  if (!rawVersionId) {
    return {
      items,
      outfitId: undefined,
      outfitVersionId: undefined,
    }
  }

  return {
    items,
    outfitId: rawOutfitId,
    outfitVersionId: rawVersionId,
  }
}

/**
 * Builds the reference choices list for /studio and /settings, preserving user uploads,
 * the top 24 built-in entries, AND backfilling any configured default or overridden
 * built-in reference beyond index 23 so it never silently falls back to choices[0].
 */
export function buildReferenceChoices<T extends { id: string }>(params: {
  userChoices: ResolvedReferenceSummary[]
  builtinPool: T[]
  overridePool?: T[]
  mapBuiltin: (item: T) => ResolvedReferenceSummary
  defaultRefKey: string
  overrideRefKey: string | null
  limit?: number
}): ResolvedReferenceSummary[] {
  const limit = params.limit ?? 24
  const builtins = params.builtinPool.slice(0, limit).map(params.mapBuiltin)

  const ensureKey = (key: string | null | undefined, pool: T[]) => {
    if (!key || !key.startsWith('builtin:')) return
    if (builtins.some((b) => b.refKey === key)) return
    const parsed = parseRefKey(key)
    const hit = pool.find((item) => item.id === parsed.id)
    if (hit) {
      builtins.unshift(params.mapBuiltin(hit))
    }
  }

  ensureKey(params.defaultRefKey, params.builtinPool)
  ensureKey(params.overrideRefKey, params.overridePool ?? params.builtinPool)

  return [...params.userChoices, ...builtins]
}
