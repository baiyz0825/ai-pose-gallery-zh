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

export type WardrobeStatus = 'draft' | 'confirmed' | 'archived'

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

export interface WardrobeVersion {
  id: string
  version: number
  assetId: string
  createdAt: string
  assetContentUrl: string
  name: string
  category: WardrobeCategory
  status: WardrobeStatus
  tags: string[]
  attributes?: unknown
}

export interface WardrobeItem {
  id: string
  slug: string
  status: WardrobeStatus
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
  slug: string
  name: string
  category: WardrobeCategory
  status?: Exclude<WardrobeStatus, 'archived'>
  tags?: string[]
  attributes?: unknown
  assetId: string
}

export interface CreateWardrobeVersionPayload {
  name?: string
  category?: WardrobeCategory
  status?: WardrobeStatus
  tags?: string[]
  attributes?: unknown
  assetId?: string
}

export type WardrobeItemCreatePayload = CreateWardrobeItemPayload
export type WardrobeVersionPayload = CreateWardrobeVersionPayload

export interface WardrobeVersionResponse {
  data: WardrobeItem
}
