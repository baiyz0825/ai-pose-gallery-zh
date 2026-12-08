import { queryOptions } from '@tanstack/react-query'
import type { GarmentAttributes } from '@/lib/garmentMeta'
import { normalizeImageForUpload } from '@/lib/imageUpload'
import type {
  AssetsResponse,
  CommitWardrobeImportPayload,
  CreateWardrobeItemPayload,
  CreateWardrobeVersionPayload,
  ItemStandardizeJobView,
  PatchWardrobeItemPayload,
  SmartImportAnalyzeResponse,
  SmartImportSessionView,
  WardrobeAssetKind,
  WardrobeAssetResponse,
  WardrobeAssetSummary,
  WardrobeCategoryRecord,
  WardrobeHealthSummary,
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

export const wardrobeCategoriesQuery = queryOptions({
  queryKey: ['wardrobe', 'categories'] as const,
  queryFn: async () => (await requestJson<{ data: WardrobeCategoryRecord[] }>('/api/wardrobe/categories')).data,
  staleTime: 30_000,
})

export const wardrobeHealthQuery = queryOptions({
  queryKey: ['wardrobe', 'health'] as const,
  queryFn: async () => (await requestJson<{ data: WardrobeHealthSummary }>('/api/wardrobe/health')).data,
  staleTime: 15_000,
})

export async function uploadAsset(
  file: Blob | File,
  options?: {
    kind?: WardrobeAssetKind
    source?: 'upload' | 'outfit_composite' | 'import' | 'builtin_gallery'
    filename?: string
  },
): Promise<WardrobeAssetSummary> {
  const params = new URLSearchParams()
  if (options?.kind) params.set('kind', options.kind)
  if (options?.source) params.set('source', options.source)
  const qs = params.toString() ? `?${params.toString()}` : ''
  const normalized = await normalizeImageForUpload(file, { filename: options?.filename })
  const form = new FormData()
  form.append('file', normalized.blob, normalized.filename)
  const response = await requestJson<WardrobeAssetResponse>(`/api/assets${qs}`, {
    method: 'POST',
    body: form,
  })
  return response.data
}

export async function listWardrobeCategories(): Promise<WardrobeCategoryRecord[]> {
  return (await requestJson<{ data: WardrobeCategoryRecord[] }>('/api/wardrobe/categories')).data
}

export async function createWardrobeCategory(name: string): Promise<WardrobeCategoryRecord> {
  return (await requestJson<{ data: WardrobeCategoryRecord }>('/api/wardrobe/categories', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name }),
  })).data
}

export function deleteWardrobeCategory(id: string): Promise<void> {
  return requestNoContent(`/api/wardrobe/categories/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function listWardrobeItemsFiltered(params?: {
  includeArchived?: boolean
  status?: 'active' | 'idle' | 'archived'
  category?: string
  season?: string
  q?: string
}): Promise<WardrobeItem[]> {
  const sp = new URLSearchParams()
  if (params?.includeArchived) sp.set('includeArchived', 'true')
  if (params?.status) sp.set('status', params.status)
  if (params?.category) sp.set('category', params.category)
  if (params?.season) sp.set('season', params.season)
  if (params?.q) sp.set('q', params.q)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return (await requestJson<WardrobeItemsResponse>(`/api/wardrobe/items${qs}`)).data
}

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

export async function patchWardrobeItem(id: string, payload: PatchWardrobeItemPayload): Promise<WardrobeItem> {
  const response = await requestJson<WardrobeItemResponse>(`/api/wardrobe/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
  return response.data
}

export async function restoreWardrobeItem(id: string): Promise<WardrobeItem> {
  const response = await requestJson<WardrobeItemResponse>(`/api/wardrobe/items/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
  })
  return response.data
}

export async function wearWardrobeItem(id: string): Promise<WardrobeItem> {
  const response = await requestJson<WardrobeItemResponse>(`/api/wardrobe/items/${encodeURIComponent(id)}/wear`, {
    method: 'POST',
  })
  return response.data
}

export function archiveWardrobeItem(id: string): Promise<void> {
  return requestNoContent(`/api/wardrobe/items/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function getWardrobeHealth(): Promise<WardrobeHealthSummary> {
  return (await requestJson<{ data: WardrobeHealthSummary }>('/api/wardrobe/health')).data
}

export const importQueryKeys = {
  sessions: ['wardrobe', 'import-sessions'] as const,
}

export async function analyzeWardrobeImport(assetIds: string[]): Promise<SmartImportAnalyzeResponse> {
  return (await requestJson<{ data: SmartImportAnalyzeResponse }>('/api/wardrobe/import/analyze', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ assetIds }),
  })).data
}

export async function startAsyncWardrobeImport(
  assetIds: string[],
  options?: { autoStandardize?: boolean },
): Promise<SmartImportSessionView> {
  return (await requestJson<{ data: SmartImportSessionView }>('/api/wardrobe/import/analyze', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      assetIds,
      async: true,
      autoStandardize: options?.autoStandardize ?? true,
    }),
  })).data
}

export async function listWardrobeImportSessions(limit = 20): Promise<SmartImportSessionView[]> {
  return (await requestJson<{ data: SmartImportSessionView[] }>(
    `/api/wardrobe/import/sessions?limit=${encodeURIComponent(String(limit))}`,
  )).data
}

export function deleteWardrobeImportSession(sessionId: string): Promise<void> {
  return requestNoContent(`/api/wardrobe/import/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  })
}

export async function commitWardrobeImport(payload: CommitWardrobeImportPayload): Promise<WardrobeItem[]> {
  return (await requestJson<{ data: { items: WardrobeItem[] } }>('/api/wardrobe/import/commit', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data.items
}

export async function getWardrobeImportSession(sessionId: string): Promise<SmartImportSessionView> {
  return (await requestJson<{ data: SmartImportSessionView }>(
    `/api/wardrobe/import/sessions/${encodeURIComponent(sessionId)}`,
  )).data
}

export interface ImportDraftOverride {
  id: string
  name?: string
  category?: string
  colorName?: string
  material?: string
  size?: string
  attributes?: GarmentAttributes
}

export async function startImportStandardize(
  sessionId: string,
  draftIds?: string[],
  draftOverrides?: ImportDraftOverride[],
): Promise<SmartImportSessionView> {
  const payload: {
    draftIds?: string[]
    draftOverrides?: ImportDraftOverride[]
  } = {}
  if (draftIds?.length) payload.draftIds = draftIds
  if (draftOverrides?.length) payload.draftOverrides = draftOverrides

  return (await requestJson<{ data: SmartImportSessionView }>(
    `/api/wardrobe/import/sessions/${encodeURIComponent(sessionId)}/standardize`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    },
  )).data
}

export async function startWardrobeItemStandardize(itemId: string): Promise<ItemStandardizeJobView> {
  return (await requestJson<{ data: ItemStandardizeJobView }>(
    `/api/wardrobe/items/${encodeURIComponent(itemId)}/standardize`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({}),
    },
  )).data
}

export async function getWardrobeStandardizeJob(jobId: string): Promise<ItemStandardizeJobView> {
  return (await requestJson<{ data: ItemStandardizeJobView }>(
    `/api/wardrobe/standardize-jobs/${encodeURIComponent(jobId)}`,
  )).data
}
