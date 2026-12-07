import type { RenderQualityTier } from './render'
import type { WardrobeSeason } from './wardrobe'
import type { UserProfile } from '@/lib/garmentMeta'

export type OutfitScene = '日常通勤' | '约会出游' | '周末休闲' | '正式场合'

export interface OutfitTryOnMeta {
  portrait: string
  pose: string
  quality: string
  seed: string
  generatedAt: string
}

export interface InspirationItem {
  id: string
  title: string
  outfitId: string | null
  outfitVersionId: string | null
  resultId: string | null
  assetId: string
  assetContentUrl: string
  scene: OutfitScene | string
  date: string
  calendarDay?: number | null
  itemIds: string[]
  poseLabel: string
  portraitLabel: string
  quality: string
  seed: string
  favorite: boolean
  createdAt: string
}

export interface CalendarEntry {
  date: string
  name: string
  itemIds: string[]
  outfitId?: string | null
  inspirationId?: string | null
  tryOnAssetId?: string | null
  tryOnImageUrl?: string | null
  weather?: string
  updatedAt?: string
}

export type ReferenceKind = 'poses' | 'costumes' | 'portraits'

export interface UserReferenceItem {
  id: string
  kind: ReferenceKind
  title: string
  subtitle: string
  assetId: string
  assetContentUrl: string
  itemIds: string[]
  poseStyle?: string | null
  isDefault: boolean
  createdAt: string
}

export interface ReferencesOverviewResponse {
  items: UserReferenceItem[]
  favoriteKeys: string[]
  defaults: {
    portraitRef: string
    poseRef: string
  }
}

export type RenderDispatchMode = 'foreground' | 'background'

export interface AppSettings {
  defaultPortraitRef: string
  defaultPoseRef: string
  quality: RenderQualityTier
  renderDispatchMode?: RenderDispatchMode
  weeklyBudget: number
  vlmEndpoint: string
  vlmModel?: string
  hasVlmKey?: boolean
  vlmApiKeyMasked?: string
  comfyEndpoint: string
  weatherCity?: string
  userProfile?: UserProfile
  notifyDone: boolean
  notifyIdle: boolean
}

export interface UpdateAppSettingsPayload {
  defaultPortraitRef?: string
  defaultPoseRef?: string
  quality?: RenderQualityTier
  renderDispatchMode?: RenderDispatchMode
  weeklyBudget?: number
  vlmEndpoint?: string
  vlmModel?: string
  vlmApiKey?: string
  comfyEndpoint?: string
  weatherCity?: string
  userProfile?: UserProfile
  notifyDone?: boolean
  notifyIdle?: boolean
}

export interface CreditLedgerItem {
  id: string
  weekKey: string
  delta: number
  reason: string
  taskId: string | null
  createdAt: string
}

export interface CreditsOverview {
  weekKey: string
  weeklyBudget: number
  usedCredits: number
  remainingCredits: number
  recentLedger: CreditLedgerItem[]
}

export interface TestConnectionResponse {
  ok: boolean
  latencyMs: number
  info: string
  models?: string[]
}

export type WeatherLocationSource = 'gps' | 'ip' | 'manual' | 'fallback'

export interface WeatherSnapshot {
  city: string
  tempC: number
  tempMin: number
  tempMax: number
  condition: '晴' | '多云' | '阴' | '雨' | '风' | '雪'
  rainProb: number
  windKmh: number
  summary: string
  source: 'live' | 'fallback'
  locationSource?: WeatherLocationSource
  updatedAt: string
}

export interface RagRecommendation {
  id: string
  title: string
  scene: OutfitScene | string
  season?: WardrobeSeason
  tempRange: string
  matchScore: number
  styleTags: string[]
  itemIds: string[]
  reasoning: string
  revivesIdleId?: string | null
  colorHarmonyScore?: number
  colorHarmonyLabel?: string
  paletteHex?: string[]
  silhouetteNote?: string | null
  weatherWarning?: string | null
  recentRepeatCount?: number
  outfitPrompt?: string
}

export interface RecommendationQueryPayload {
  query?: string
  scene?: string
  weatherTemp?: number
  weatherCondition?: string
  preferIdle?: boolean
  formalityDelta?: number
  lockedItemIds?: string[]
  excludeItemIds?: string[]
  limit?: number
}

export interface RecommendationChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface RecommendationChatContext {
  weatherTemp?: number
  weatherCondition?: string
  city?: string
  scene?: string
  preferIdle?: boolean
  formalityDelta?: number
  lockedItemIds?: string[]
  excludeItemIds?: string[]
}

export interface RecommendationChatResponse {
  reply: string
  mode: 'llm' | 'local'
  modelUsed?: string
  recommendations: RagRecommendation[]
  followUps: string[]
  appliedConstraints: {
    weatherTemp?: number
    weatherCondition?: string
    scene?: string
    preferIdle?: boolean
    formalityDelta?: number
  }
}

export type TryOnPoseMode = 'dwpose' | 'original'

export interface AvatarGenerateJobView {
  jobId: string
  status: 'queued' | 'processing' | 'done' | 'failed'
  assetId?: string | null
  imageUrl?: string | null
  reference?: UserReferenceItem
  error?: string | null
}
