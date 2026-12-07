export type RenderJsonValue = null | boolean | string | number | RenderJsonValue[] | { [key: string]: RenderJsonValue }

export type RenderJsonObject = { [key: string]: RenderJsonValue }

export type RenderTaskStatus = 'pending' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'completed'
export type RenderOutcome = 'accepted' | 'unknown_submission' | 'temporary' | 'terminal_failure'
export type RenderErrorCode = 'unknown_submission' | 'temporary' | 'terminal_failure' | 'output_conflict'
export type RenderQualityTier = 'fast' | 'standard' | 'hd'

export interface RenderRecipeInputRequest {
  inputKind: string
  assetId?: string | null
  wardrobeItemVersionId?: string | null
  outfitVersionId?: string | null
  snapshot?: RenderJsonValue
  position?: number
}

export interface CreateRenderRecipeRequest {
  name: string
  version?: number
  recipe: RenderJsonValue
  inputs?: RenderRecipeInputRequest[]
}

export interface RenderRecipe {
  id: string
  name: string
  version: number
  recipe: RenderJsonValue
  snapshot: RenderJsonValue
  createdAt: string
}

export interface CreateRenderTaskRequest {
  recipeId?: string
  recipeVersion?: number
  assetId?: string
  wardrobeItemVersionId?: string
  outfitVersionId?: string
  wardrobeAssetId?: string
  poseAssetId?: string
  poseVariant?: string
  poseMode?: 'dwpose' | 'original'
  quality?: RenderQualityTier
  outfitId?: string
  bindToOutfit?: boolean
  prompt?: string
  seed?: number
}

export interface RenderTask {
  id: string
  kind: string
  status: RenderTaskStatus
  outfitId?: string | null
  quality?: RenderQualityTier
  creditCost?: number
  snapshot: RenderJsonValue
  idempotencyKey: string | null
  createdAt: string
}

export interface RenderJob {
  id: string
  taskId: string
  externalJobId: string | null
  status: RenderTaskStatus
  workflow: RenderJsonObject
  snapshot: RenderJsonValue
  createdAt: string
}

export interface RenderResult {
  id: string
  taskId: string
  comfyJobId: string | null
  assetId: string | null
  outputKey: string | null
  idempotencyKey: string | null
  status: RenderTaskStatus
  snapshot: RenderJsonValue
  createdAt: string
}

export interface RenderTaskView {
  task: RenderTask
  job: RenderJob | null
  results: RenderResult[]
  outcome?: RenderOutcome
  error?: string
  waiting?: boolean
  retryable?: boolean
  errorCode?: RenderErrorCode
  quality?: RenderQualityTier
  creditCost?: number
  remainingCredits?: number
}

export interface RenderQueueStatus {
  online: boolean
  runningCount: number
  pendingCount: number
  comfyUrl: string | null
}

export interface RenderRecoveryRequest {
  promptId?: string
  clientId?: string
}

export interface RenderDataResponse<T> {
  data: T
}

export interface RenderErrorBody {
  error?: {
    code?: string
    message?: string
    detail?: RenderJsonValue
  }
}

export type RenderRecipeResponse = RenderDataResponse<RenderRecipe>
export type RenderTaskResponse = RenderDataResponse<RenderTaskView>
export type RenderTaskListResponse = RenderDataResponse<RenderTaskView[]>
export type RenderResultsResponse = RenderDataResponse<RenderResult[]>
export type RenderReconcileResponse = RenderDataResponse<RenderTaskView>
export type RenderQueueResponse = RenderDataResponse<RenderQueueStatus>
