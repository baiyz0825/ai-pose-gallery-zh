import type { GarmentAttributes } from '@/lib/garmentMeta'

export type WardrobeCategory =
  | 'upper'
  | 'lower'
  | 'onepiece'
  | 'outerwear'
  | 'underwear'
  | 'socks'
  | 'shoes'
  | 'accessory'
  | 'other'
  | (string & {})

export type WardrobeStatus = 'draft' | 'confirmed' | 'archived'
export type WardrobeWearStatus = '可穿' | '在洗' | '待熨'
export type WardrobeSeason = '春秋' | '夏季' | '冬季' | '四季'

export type WardrobeAssetKind = 'reference' | 'wardrobe' | 'generated'
export type WardrobeAssetMetadataStatus = 'pending' | 'parsed' | 'confirmed' | 'failed'

export interface WardrobeAssetSummary {
  id: string
  kind: WardrobeAssetKind
  source: string
  sha256: string
  mime: string
  extension: string
  byteSize: number
  width: number | null
  height: number | null
  metadataStatus: WardrobeAssetMetadataStatus
  createdAt: string
  contentUrl: string
}

export interface WardrobeCategoryRecord {
  id: string
  name: string
  legacyKey: string | null
  sortOrder: number
  isBuiltin: boolean
  itemCount: number
}

export interface WardrobeVersion {
  id: string
  version: number
  assetId: string
  createdAt: string
  assetContentUrl: string
  cutoutAssetId?: string | null
  cutoutContentUrl?: string | null
  standardizedAssetId?: string | null
  standardizedContentUrl?: string | null
  name: string
  category: WardrobeCategory
  status: WardrobeStatus
  tags: string[]
  attributes?: GarmentAttributes
}

export interface WardrobeItem {
  id: string
  slug: string
  status: WardrobeStatus
  favorite?: boolean
  wearCount?: number
  lastWornAt?: string | null
  lastWornDays?: number | null
  wearStatus?: WardrobeWearStatus
  season?: WardrobeSeason
  colorHex?: string
  colorName?: string
  size?: string
  material?: string
  archivedAt?: string | null
  createdAt: string
  currentVersion: WardrobeVersion
}

export interface WardrobeItemsResponse {
  data: WardrobeItem[]
}

export interface WardrobeItemResponse {
  data: WardrobeItem
}

export interface AssetsResponse {
  data: WardrobeAssetSummary[]
}

export interface WardrobeAssetResponse {
  data: WardrobeAssetSummary
}

export interface CreateWardrobeItemPayload {
  slug?: string
  name: string
  category: WardrobeCategory
  status?: Exclude<WardrobeStatus, 'archived'>
  tags?: string[]
  attributes?: GarmentAttributes
  assetId: string
  cutoutAssetId?: string
  standardizedAssetId?: string
  favorite?: boolean
  wearStatus?: WardrobeWearStatus
  season?: WardrobeSeason
  colorHex?: string
  colorName?: string
  size?: string
  material?: string
  lastWornAt?: string
  wearCount?: number
}

export interface CreateWardrobeVersionPayload {
  name?: string
  category?: WardrobeCategory
  status?: WardrobeStatus
  tags?: string[]
  attributes?: GarmentAttributes | null
  assetId?: string
  cutoutAssetId?: string | null
  standardizedAssetId?: string | null
}

export interface PatchWardrobeItemPayload {
  name?: string
  category?: WardrobeCategory
  status?: WardrobeStatus
  tags?: string[]
  attributes?: GarmentAttributes | null
  assetId?: string
  cutoutAssetId?: string | null
  standardizedAssetId?: string | null
  favorite?: boolean
  wearStatus?: WardrobeWearStatus
  season?: WardrobeSeason
  colorHex?: string
  colorName?: string
  size?: string
  material?: string
  wearCount?: number
  lastWornAt?: string | null
}

export interface WardrobeHealthSummary {
  score: number
  activeCount: number
  outfitCount: number
  idleCount: number
  idleItems: WardrobeItem[]
  categoryDistribution: Record<string, number>
  statusDistribution: Record<string, number>
}

export type StandardizeStatus = 'idle' | 'queued' | 'processing' | 'done' | 'failed'
export type SmartImportStage = 'queued' | 'rembg' | 'recognizing' | 'standardizing' | 'ready' | 'failed'

export interface SmartImportDraft {
  id: string
  assetId: string
  originalImageUrl?: string
  originalCutoutAssetId?: string | null
  originalCutoutImageUrl?: string | null
  cutoutAssetId?: string | null
  cutoutImageUrl?: string | null
  standardizedCutoutAssetId?: string | null
  standardizedCutoutImageUrl?: string | null
  standardizedAssetId?: string | null
  standardizedImageUrl?: string | null
  standardizeStatus?: StandardizeStatus
  standardizeError?: string | null
  imageUrl: string
  name: string
  category: string
  season: WardrobeSeason
  colorHex?: string
  colorName?: string
  size?: string
  material?: string
  tags?: string[]
  attributes?: GarmentAttributes
  confidence: number
  duplicate?: boolean
  duplicateItemId?: string
}

export interface SmartImportAnalyzeResponse {
  sessionId: string
  mode: 'vlm' | 'florence2' | 'fallback'
  stage?: SmartImportStage
  status?: string
  drafts: SmartImportDraft[]
}

export interface SmartImportSessionView {
  sessionId: string
  status: string
  stage?: SmartImportStage
  mode?: 'vlm' | 'florence2' | 'fallback'
  sourceAssetIds?: string[]
  previewThumbUrl?: string | null
  autoStandardize?: boolean
  error?: string | null
  createdAt?: string
  drafts: SmartImportDraft[]
  progress: {
    total: number
    completed: number
    failed: number
    running: number
  }
}

export interface ItemStandardizeJobView {
  jobId: string
  itemId: string
  status: 'queued' | 'processing' | 'done' | 'failed'
  standardizedAssetId?: string | null
  standardizedImageUrl?: string | null
  cutoutAssetId?: string | null
  cutoutImageUrl?: string | null
  error?: string | null
  item?: WardrobeItem
}

export interface CommitWardrobeImportPayload {
  sessionId?: string
  items: Array<{
    name: string
    category: string
    season: WardrobeSeason
    assetId: string
    cutoutAssetId?: string | null
    standardizedAssetId?: string | null
    colorHex?: string
    colorName?: string
    size?: string
    material?: string
    tags?: string[]
    attributes?: GarmentAttributes
  }>
}

export type WardrobeItemCreatePayload = CreateWardrobeItemPayload
export type WardrobeVersionPayload = CreateWardrobeVersionPayload

export interface WardrobeVersionResponse {
  data: WardrobeItem
}
