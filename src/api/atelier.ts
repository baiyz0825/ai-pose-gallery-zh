import { queryOptions } from '@tanstack/react-query'
import { requestJson, requestNoContent } from '@/api/wardrobe'
import type {
  AppSettings,
  AvatarGenerateJobView,
  CalendarEntry,
  CreditsOverview,
  InspirationItem,
  RagRecommendation,
  RecommendationChatContext,
  RecommendationChatMessage,
  RecommendationChatResponse,
  RecommendationQueryPayload,
  ReferenceKind,
  ReferencesOverviewResponse,
  TestConnectionResponse,
  UpdateAppSettingsPayload,
  UserReferenceItem,
  WeatherSnapshot,
} from '@/types/atelier'

const JSON_HEADERS = { 'Content-Type': 'application/json' }

/* -------------------- Inspirations -------------------- */
export const inspirationsQuery = (params?: { scene?: string; favorite?: boolean; q?: string }) =>
  queryOptions({
    queryKey: ['atelier', 'inspirations', params ?? {}] as const,
    queryFn: async () => {
      const sp = new URLSearchParams()
      if (params?.scene) sp.set('scene', params.scene)
      if (params?.favorite) sp.set('favorite', 'true')
      if (params?.q) sp.set('q', params.q)
      const qs = sp.toString() ? `?${sp.toString()}` : ''
      return (await requestJson<{ data: InspirationItem[] }>(`/api/inspirations${qs}`)).data
    },
    staleTime: 30_000,
  })

export async function createInspiration(payload: {
  title: string
  assetId: string
  resultId?: string
  outfitId?: string
  outfitVersionId?: string
  scene?: string
  date?: string
  calendarDay?: number
  itemIds?: string[]
  poseLabel?: string
  portraitLabel?: string
  quality?: string
  seed?: string
  favorite?: boolean
}): Promise<InspirationItem> {
  return (await requestJson<{ data: InspirationItem }>('/api/inspirations', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export async function patchInspiration(
  id: string,
  payload: { title?: string; favorite?: boolean; calendarDay?: number; scene?: string },
): Promise<InspirationItem> {
  return (await requestJson<{ data: InspirationItem }>(`/api/inspirations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export function deleteInspiration(id: string): Promise<void> {
  return requestNoContent(`/api/inspirations/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/* -------------------- Calendar -------------------- */
export const calendarQuery = (month: string) =>
  queryOptions({
    queryKey: ['atelier', 'calendar', month] as const,
    queryFn: async () => {
      const sp = new URLSearchParams({ month })
      return (await requestJson<{ data: Record<string, CalendarEntry> }>(`/api/calendar?${sp.toString()}`)).data
    },
    staleTime: 30_000,
  })

export async function upsertCalendarEntry(
  date: string,
  payload: {
    name: string
    itemIds: string[]
    outfitId?: string
    inspirationId?: string
    tryOnAssetId?: string
    weather?: string
  },
): Promise<CalendarEntry> {
  return (await requestJson<{ data: CalendarEntry }>(`/api/calendar/${encodeURIComponent(date)}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export function deleteCalendarEntry(date: string): Promise<void> {
  return requestNoContent(`/api/calendar/${encodeURIComponent(date)}`, { method: 'DELETE' })
}

/* -------------------- References -------------------- */
export const referencesQuery = (kind?: ReferenceKind) =>
  queryOptions({
    queryKey: ['atelier', 'references', kind ?? 'all'] as const,
    queryFn: async () => {
      const qs = kind ? `?kind=${encodeURIComponent(kind)}` : ''
      return (await requestJson<{ data: ReferencesOverviewResponse }>(`/api/references${qs}`)).data
    },
    staleTime: 30_000,
  })

export async function createUserReference(payload: {
  kind: ReferenceKind
  title: string
  subtitle?: string
  assetId: string
  itemIds?: string[]
  poseStyle?: string
  setAsDefault?: boolean
}): Promise<UserReferenceItem> {
  return (await requestJson<{ data: UserReferenceItem }>('/api/references', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export function deleteUserReference(id: string): Promise<void> {
  return requestNoContent(`/api/references/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function toggleReferenceFavorite(
  refKey: string,
  kind?: ReferenceKind,
): Promise<{ refKey: string; favorite: boolean }> {
  return (await requestJson<{ data: { refKey: string; favorite: boolean } }>(
    `/api/references/${encodeURIComponent(refKey)}/favorite`,
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(kind ? { kind } : {}),
    },
  )).data
}

/* -------------------- Settings & Credits -------------------- */
export const appSettingsQuery = queryOptions({
  queryKey: ['atelier', 'settings'] as const,
  queryFn: async () => (await requestJson<{ data: AppSettings }>('/api/settings')).data,
  staleTime: 30_000,
})

export const creditsQuery = queryOptions({
  queryKey: ['atelier', 'credits'] as const,
  queryFn: async () => (await requestJson<{ data: CreditsOverview }>('/api/credits')).data,
  staleTime: 10_000,
})

export async function updateAppSettings(payload: UpdateAppSettingsPayload): Promise<AppSettings> {
  return (await requestJson<{ data: AppSettings }>('/api/settings', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export async function testEngineConnection(payload: {
  target: 'comfyui' | 'vlm'
  endpoint: string
  apiKey?: string
}): Promise<TestConnectionResponse> {
  return (await requestJson<{ data: TestConnectionResponse }>('/api/settings/test-connection', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

/* -------------------- Weather -------------------- */
export const weatherQuery = (city?: string) =>
  queryOptions({
    queryKey: ['atelier', 'weather', city ?? 'auto'] as const,
    queryFn: async () => {
      const qs = city?.trim() ? `?city=${encodeURIComponent(city.trim())}` : ''
      return (await requestJson<{ data: WeatherSnapshot }>(`/api/weather${qs}`)).data
    },
    staleTime: 10 * 60_000,
  })

/* -------------------- RAG Recommendations & Multi-turn Chat -------------------- */
export async function queryRecommendations(payload: RecommendationQueryPayload): Promise<RagRecommendation[]> {
  return (await requestJson<{ data: RagRecommendation[] }>('/api/recommendations/query', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export async function chatRecommendations(payload: {
  messages: RecommendationChatMessage[]
  context?: RecommendationChatContext
}): Promise<RecommendationChatResponse> {
  return (await requestJson<{ data: RecommendationChatResponse }>('/api/recommendations/chat', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

/* -------------------- Personalized Body Avatar -------------------- */
export async function startAvatarGenerate(payload: {
  faceAssetId?: string
  facePortraitRef?: string
  userProfile?: import('@/lib/garmentMeta').UserProfile
  setAsDefault?: boolean
}): Promise<AvatarGenerateJobView> {
  return (await requestJson<{ data: AvatarGenerateJobView }>('/api/avatar/generate', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })).data
}

export async function getAvatarGenerateJob(jobId: string): Promise<AvatarGenerateJobView> {
  return (await requestJson<{ data: AvatarGenerateJobView }>(
    `/api/avatar/jobs/${encodeURIComponent(jobId)}`,
  )).data
}
