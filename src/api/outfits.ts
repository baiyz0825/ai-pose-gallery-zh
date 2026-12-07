import { queryOptions } from '@tanstack/react-query'
import type { OutfitAggregatedMeta } from '@/lib/garmentMeta'
import type { OutfitScene, OutfitTryOnMeta } from '@/types/atelier'
import type { WardrobeSeason } from '@/types/wardrobe'

export interface OutfitMember {
  id: string
  slot: string
  wardrobeItemId?: string
  wardrobeItemVersionId: string
  assetContentUrl?: string
  snapshot: unknown
  createdAt: string
}

export interface OutfitVersion {
  id: string
  outfitId: string
  version: number
  canonicalAssetId?: string | null
  canonicalImageUrl?: string | null
  snapshot: unknown
  createdAt: string
  members: OutfitMember[]
}

export interface Outfit {
  id: string
  name: string
  scene?: OutfitScene | string
  season?: WardrobeSeason
  tempRange?: string
  styleTags?: string[]
  notes?: string
  favorite?: boolean
  wearCount?: number
  lastWornDate?: string | null
  canonicalAssetId?: string | null
  canonicalImageUrl?: string | null
  collageAssetId?: string | null
  collageImageUrl?: string | null
  synthesizedAssetId?: string | null
  synthesizedImageUrl?: string | null
  aggregatedMeta?: OutfitAggregatedMeta
  tryOnAssetId?: string | null
  tryOnImageUrl?: string | null
  tryOnMeta?: OutfitTryOnMeta | null
  createdAt: string
  updatedAt?: string
  currentVersion: OutfitVersion
}

export interface CreateOutfitMemberInput {
  slot: string
  wardrobeItemVersionId: string
}

export interface CreateOutfitPayload {
  name: string
  members: CreateOutfitMemberInput[]
  scene?: OutfitScene | string
  season?: WardrobeSeason
  tempRange?: string
  styleTags?: string[]
  notes?: string
  favorite?: boolean
  canonicalAssetId?: string
}

export interface PatchOutfitPayload {
  name?: string
  scene?: OutfitScene | string
  season?: WardrobeSeason
  tempRange?: string
  styleTags?: string[]
  notes?: string
  favorite?: boolean
  canonicalAssetId?: string | null
}

export interface CreateOutfitVersionPayload {
  members: CreateOutfitMemberInput[]
  canonicalAssetId?: string
}

interface DataResponse<T> {
  data: T
}

export class OutfitApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'OutfitApiError'
    this.status = status
    this.code = code
  }
}

async function requestOutfitJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new OutfitApiError(0, '业务数据服务暂时无法连接')
  }
  if (response.status === 204) return undefined as T
  let body: DataResponse<T> | { error?: { code?: string; message?: string } } | undefined
  try {
    body = await response.json() as DataResponse<T> | { error?: { code?: string; message?: string } }
  } catch {
    body = undefined
  }
  if (!response.ok) {
    const errObj = body && 'error' in body ? body.error : undefined
    const message = typeof errObj?.message === 'string'
      ? errObj.message
      : `业务数据请求失败（HTTP ${response.status}）`
    throw new OutfitApiError(response.status, message, typeof errObj?.code === 'string' ? errObj.code : undefined)
  }
  if (!body || !('data' in body)) throw new OutfitApiError(response.status, '业务数据响应格式无效')
  return body.data
}

export function listOutfits(): Promise<Outfit[]> {
  return requestOutfitJson<Outfit[]>('/api/outfits')
}

export function listOutfitsFiltered(params?: {
  scene?: string
  tryOnStatus?: 'all' | 'tried' | 'untried'
  q?: string
}): Promise<Outfit[]> {
  const sp = new URLSearchParams()
  if (params?.scene) sp.set('scene', params.scene)
  if (params?.tryOnStatus && params.tryOnStatus !== 'all') sp.set('tryOnStatus', params.tryOnStatus)
  if (params?.q) sp.set('q', params.q)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return requestOutfitJson<Outfit[]>(`/api/outfits${qs}`)
}

export function getOutfitVersions(outfitId: string): Promise<OutfitVersion[]> {
  return requestOutfitJson<OutfitVersion[]>(`/api/outfits/${encodeURIComponent(outfitId)}/versions`)
}

export function createOutfit(payload: CreateOutfitPayload): Promise<Outfit> {
  return requestOutfitJson<Outfit>('/api/outfits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function patchOutfit(outfitId: string, payload: PatchOutfitPayload): Promise<Outfit> {
  return requestOutfitJson<Outfit>(`/api/outfits/${encodeURIComponent(outfitId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function createOutfitVersion(outfitId: string, payload: CreateOutfitVersionPayload): Promise<Outfit> {
  return requestOutfitJson<Outfit>(`/api/outfits/${encodeURIComponent(outfitId)}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function deleteOutfit(outfitId: string): Promise<void> {
  return requestOutfitJson<void>(`/api/outfits/${encodeURIComponent(outfitId)}`, {
    method: 'DELETE',
  })
}

export interface OutfitSynthesizeJobView {
  jobId: string
  outfitId: string
  status: 'queued' | 'processing' | 'done' | 'failed'
  synthesizedAssetId?: string | null
  synthesizedImageUrl?: string | null
  collageAssetId?: string | null
  collageImageUrl?: string | null
  error?: string | null
  outfit?: Outfit
}

export function startOutfitSynthesize(outfitId: string): Promise<OutfitSynthesizeJobView> {
  return requestOutfitJson<OutfitSynthesizeJobView>(`/api/outfits/${encodeURIComponent(outfitId)}/synthesize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
}

export function getOutfitSynthesizeJob(jobId: string): Promise<OutfitSynthesizeJobView> {
  return requestOutfitJson<OutfitSynthesizeJobView>(`/api/outfits/synthesize-jobs/${encodeURIComponent(jobId)}`)
}

export const outfitsQuery = queryOptions({
  queryKey: ['business', 'outfits'],
  queryFn: listOutfits,
  staleTime: 30_000,
})

export const outfitVersionsQuery = (outfitId: string) => queryOptions({
  queryKey: ['business', 'outfits', outfitId, 'versions'],
  queryFn: () => getOutfitVersions(outfitId),
  staleTime: 30_000,
  enabled: Boolean(outfitId),
})
