import { queryOptions } from '@tanstack/react-query'
import type {
  AssetsResponse,
  CreateWardrobeItemPayload,
  CreateWardrobeVersionPayload,
  WardrobeItem,
  WardrobeItemResponse,
  WardrobeItemsResponse,
} from '@/types/wardrobe'

export type WardrobeApiErrorBody = {
  error?: {
    code?: string
    message?: string
  }
}

export async function requestJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init)
  const text = await response.text()
  const body = text ? (JSON.parse(text) as unknown) : undefined

  if (!response.ok) {
    const error = body as WardrobeApiErrorBody | undefined
    throw new Error(error?.error?.message ?? `Wardrobe request failed (${response.status})`)
  }

  return body as T
}

export async function requestNoContent(input: RequestInfo | URL, init?: RequestInit): Promise<void> {
  const response = await fetch(input, init)
  if (response.status === 204) return

  const text = await response.text()
  const body = text ? (JSON.parse(text) as unknown) : undefined
  if (!response.ok) {
    const error = body as WardrobeApiErrorBody | undefined
    throw new Error(error?.error?.message ?? `Wardrobe request failed (${response.status})`)
  }
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export const wardrobeItemsQuery = (includeArchived = false) => queryOptions({
  queryKey: ['wardrobe', 'items', { includeArchived }] as const,
  queryFn: async () => {
    const query = includeArchived ? '?includeArchived=true' : ''
    return (await requestJson<WardrobeItemsResponse>(`/api/wardrobe/items${query}`)).data
  },
})

export const wardrobeItemQuery = (id: string) => queryOptions({
  queryKey: ['wardrobe', 'item', id] as const,
  queryFn: async () => (await requestJson<WardrobeItemResponse>(`/api/wardrobe/items/${encodeURIComponent(id)}`)).data,
})

export const wardrobeAssetsQuery = queryOptions({
  queryKey: ['assets'] as const,
  queryFn: async () => (await requestJson<AssetsResponse>('/api/assets')).data,
})

export async function createWardrobeItem(payload: CreateWardrobeItemPayload): Promise<WardrobeItem> {
  const response = await requestJson<WardrobeItemResponse>('/api/wardrobe/items', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
  return response.data
}

export async function createWardrobeVersion(id: string, payload: CreateWardrobeVersionPayload): Promise<WardrobeItem> {
  const response = await requestJson<WardrobeItemResponse>(`/api/wardrobe/items/${encodeURIComponent(id)}/versions`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
  return response.data
}

export function archiveWardrobeItem(id: string): Promise<void> {
  return requestNoContent(`/api/wardrobe/items/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
