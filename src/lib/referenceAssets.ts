import { uploadAsset, wardrobeAssetsQuery } from '@/api/wardrobe'
import { referenceImageUrl } from '@/lib/recipeImages'
import type { UserReferenceItem } from '@/types/atelier'
import type { QueryClient } from '@tanstack/react-query'

const builtinAssetIdCache = new Map<string, string>()

export interface ResolvableReference {
  refKey: string
  imageUrl?: string
  assetId?: string
  userReference?: UserReferenceItem
}

export function clearReferenceAssetCache(): void {
  builtinAssetIdCache.clear()
}

export function parseRefKey(refKey: string): { type: 'user' | 'builtin'; id: string } {
  if (refKey.startsWith('user:')) {
    return { type: 'user', id: refKey.slice('user:'.length) }
  }
  if (refKey.startsWith('builtin:')) {
    return { type: 'builtin', id: refKey.slice('builtin:'.length) }
  }
  return { type: 'builtin', id: refKey }
}

/**
 * Resolves either a `user:<id>` or `builtin:<id>` reference into a backend `asset_objects.id`.
 * If it's a built-in gallery image not yet uploaded to `asset_objects`, fetches the image blob
 * and uploads it via `POST /api/assets?kind=reference&source=builtin_gallery`, caching the ID.
 */
export async function resolveReferenceAssetId(
  ref: ResolvableReference,
  options?: { queryClient?: QueryClient },
): Promise<string> {
  if (ref.assetId) return ref.assetId
  if (ref.userReference?.assetId) return ref.userReference.assetId

  const parsed = parseRefKey(ref.refKey)
  if (parsed.type === 'user') {
    throw new Error(`未找到用户参考图资产：${ref.refKey}`)
  }

  const cached = builtinAssetIdCache.get(ref.refKey) ?? builtinAssetIdCache.get(parsed.id)
  if (cached) return cached

  if (!ref.imageUrl) {
    throw new Error(`缺少参考图地址：${ref.refKey}`)
  }

  const fetchUrl = referenceImageUrl(ref.imageUrl)
  const response = await fetch(fetchUrl)
  if (!response.ok) {
    throw new Error(`读取内置参考图失败（HTTP ${response.status}）`)
  }
  const blob = await response.blob()
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
  const uploaded = await uploadAsset(blob, {
    kind: 'reference',
    source: 'builtin_gallery',
    filename: `builtin-${parsed.id}.${ext}`,
  })
  builtinAssetIdCache.set(ref.refKey, uploaded.id)
  builtinAssetIdCache.set(parsed.id, uploaded.id)
  if (options?.queryClient) {
    void options.queryClient.invalidateQueries({ queryKey: wardrobeAssetsQuery.queryKey })
  }
  return uploaded.id
}
