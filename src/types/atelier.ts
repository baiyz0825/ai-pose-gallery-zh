import type { RenderQualityTier } from './render'
import type { WardrobeSeason } from './wardrobe'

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

export interface AppSettings {
  defaultPortraitRef: string
  defaultPoseRef: string
  quality: RenderQualityTier
  weeklyBudget: number
  vlmEndpoint: string
  hasVlmKey?: boolean
  vlmApiKeyMasked?: string
  comfyEndpoint: string
  notifyDone: boolean
  notifyIdle: boolean
}

export interface UpdateAppSettingsPayload {
  defaultPortraitRef?: string
  defaultPoseRef?: string
  quality?: RenderQualityTier
  weeklyBudget?: number
  vlmEndpoint?: string
  vlmApiKey?: string
  comfyEndpoint?: string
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
}
