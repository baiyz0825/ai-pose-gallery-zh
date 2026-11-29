import { queryOptions } from '@tanstack/react-query'

export interface OutfitMember {
  id: string
  slot: string
  wardrobeItemVersionId: string
  snapshot: unknown
  createdAt: string
}

export interface OutfitVersion {
  id: string
  outfitId: string
  version: number
  snapshot: unknown
  createdAt: string
  members: OutfitMember[]
}

export interface Outfit {
  id: string
  name: string
  createdAt: string
  currentVersion: OutfitVersion
}

interface DataResponse<T> {
  data: T
}

export class OutfitApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'OutfitApiError'
    this.status = status
  }
}

async function getData<T>(url: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } })
  } catch {
    throw new OutfitApiError(0, '业务数据服务暂时无法连接')
  }
  let body: DataResponse<T> | { error?: { message?: string } } | undefined
  try {
    body = await response.json() as DataResponse<T> | { error?: { message?: string } }
  } catch {
    body = undefined
  }
  if (!response.ok) {
    const message = body && 'error' in body && typeof body.error?.message === 'string'
      ? body.error.message
      : `业务数据请求失败（HTTP ${response.status}）`
    throw new OutfitApiError(response.status, message)
  }
  if (!body || !('data' in body)) throw new OutfitApiError(response.status, '业务数据响应格式无效')
  return body.data
}

export function listOutfits(): Promise<Outfit[]> {
  return getData<Outfit[]>('/api/outfits')
}

export function getOutfitVersions(outfitId: string): Promise<OutfitVersion[]> {
  return getData<OutfitVersion[]>(`/api/outfits/${encodeURIComponent(outfitId)}/versions`)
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
