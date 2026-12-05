import {
  attachRenderPrompt,
  createRenderRecipe,
  createRenderTask,
  getRenderTask,
  reconcileRenderTask,
  RenderApiError,
} from '@/api/render'
import type { RenderJsonObject, RenderJsonValue, RenderTaskView } from '@/types/render'
import type { GenerationSnapshot } from '@/types/gallery'

export interface ServerRenderTaskHandle {
  provider: 'comfyui'
  taskId: string
  recipeId: string
  idempotencyKey: string
  submittedAt: number
}

export interface ServerRenderResult {
  imageUrl: string
  modelUsed: string
  providerUsed: 'comfyui'
}

export interface CreateServerRenderTaskParams {
  name: string
  snapshot: unknown
  workflow: Record<string, unknown>
  recipeVersion?: number
  assetId?: string
  wardrobeItemVersionId?: string
  outfitVersionId?: string
  poseAssetId?: string
  prompt?: string
  seed?: number
}

export const BUSINESS_RENDER_UNAVAILABLE_MESSAGE = '业务渲染服务暂不可用，请检查业务服务配置后重试'

export class ServerRenderApiUnavailableError extends Error {
  constructor(message = BUSINESS_RENDER_UNAVAILABLE_MESSAGE) {
    super(message)
    this.name = 'ServerRenderApiUnavailableError'
  }
}

export class ServerRenderTaskUnknownError extends Error {
  constructor(message = 'Render task submission status is unknown') {
    super(message)
    this.name = 'ServerRenderTaskUnknownError'
  }
}

export interface CreatedServerRenderTask {
  handle: ServerRenderTaskHandle
  taskView: RenderTaskView
  idempotencyKey: string
}

const SECRET_FIELD = /(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret|token)/i
const PRIVATE_PATH_FIELD = /(?:^|[_-])(?:file)?path$|(?:^|[_-])storagekey$/i
const ABSOLUTE_PATH = /^(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/)/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function publicValue(value: unknown): RenderJsonValue {
  if (typeof value === 'string') return ABSOLUTE_PATH.test(value) ? '[REDACTED_PATH]' : value
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map(publicValue)
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !SECRET_FIELD.test(key) && !PRIVATE_PATH_FIELD.test(key))
      .map(([key, child]) => [key, publicValue(child)]))
  }
  return String(value)
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`
}

async function digest(value: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619)
  return Array.from({ length: 8 }, (_, index) => (hash + index * 2654435761 >>> 0).toString(16).padStart(8, '0')).join('')
}

function recipeInputs(snapshot: RenderJsonValue): Array<{ inputKind: string; position: number; snapshot: RenderJsonValue }> {
  const recipe = isRecord(snapshot) && isRecord(snapshot.recipe) ? snapshot.recipe : {}
  const entries: Array<{ inputKind: string; value: unknown }> = []
  for (const inputKind of ['portrait', 'costume', 'pose']) {
    const value = recipe[inputKind]
    if (value !== null && value !== undefined) entries.push({ inputKind, value })
  }
  if (isRecord(recipe.workflowImages)) {
    for (const value of Object.values(recipe.workflowImages)) entries.push({ inputKind: 'workflow-image', value })
  }
  if (Array.isArray(recipe.extraImages)) {
    for (const value of recipe.extraImages) entries.push({ inputKind: 'extra-image', value })
  }
  return entries.map(({ inputKind, value }, position) => ({ inputKind, position, snapshot: publicValue(value) }))
}

function referenceId(value: unknown, field: string): string | undefined {
  if (!isRecord(value) || typeof value[field] !== 'string' || value[field].trim() === '') return undefined
  return value[field] as string
}

function workflowSeed(workflow: unknown): number | undefined {
  if (!isRecord(workflow)) return undefined
  for (const node of Object.values(workflow)) {
    if (!isRecord(node) || !isRecord(node.inputs)) continue
    for (const field of ['seed', 'noise_seed']) {
      const value = node.inputs[field]
      if (Number.isSafeInteger(value) && (value as number) >= 0) return value as number
    }
  }
  return undefined
}

export function persistedRenderReferences(snapshot: unknown, workflow: unknown): Pick<CreateServerRenderTaskParams, 'assetId' | 'wardrobeItemVersionId' | 'outfitVersionId' | 'poseAssetId' | 'prompt' | 'seed'> {
  const root = isRecord(snapshot) ? snapshot : {}
  const recipe = isRecord(root.recipe) ? root.recipe : {}
  const portraitCandidates = [recipe.portrait, recipe]
  const wardrobeCandidates = [recipe.costume, recipe]
  const poseCandidates = [recipe.pose, recipe]
  const assetId = portraitCandidates.map((value) => referenceId(value, 'assetId')).find((value): value is string => value !== undefined)
  const poseAssetId = poseCandidates.map((value) => referenceId(value, 'assetId')).find((value): value is string => value !== undefined)
  const wardrobeItemVersionId = wardrobeCandidates.map((value) => referenceId(value, 'wardrobeItemVersionId')).find((value): value is string => value !== undefined)
  const outfitVersionId = wardrobeCandidates.map((value) => referenceId(value, 'outfitVersionId')).find((value): value is string => value !== undefined)
  const prompt = typeof root.prompt === 'string' ? root.prompt : undefined
  return { ...(assetId ? { assetId } : {}), ...(wardrobeItemVersionId ? { wardrobeItemVersionId } : {}), ...(outfitVersionId ? { outfitVersionId } : {}), ...(poseAssetId ? { poseAssetId } : {}), ...(prompt ? { prompt } : {}), ...(workflowSeed(workflow) === undefined ? {} : { seed: workflowSeed(workflow) }) }
}

async function stableRecipeName(name: string, snapshot: RenderJsonValue): Promise<string> {
  const base = name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'studio'
  const hash = await digest(stableJson(snapshot))
  return `${base}-${hash.slice(0, 16)}`
}

export function publicGenerationSnapshot(snapshot: unknown): RenderJsonValue {
  return publicValue(snapshot)
}

export async function renderTaskIdempotencyKey(snapshot: unknown, workflow: unknown): Promise<string> {
  return `studio-render-${await digest(stableJson({ snapshot: publicGenerationSnapshot(snapshot), workflow: publicGenerationSnapshot(workflow) }))}`
}

function taskViewOrThrow(view: RenderTaskView | undefined, operation: string): RenderTaskView {
  if (!view) throw new Error(`${operation} returned no task`)
  return view
}

export async function createServerRenderTask(params: CreateServerRenderTaskParams): Promise<CreatedServerRenderTask> {
  const snapshot = publicGenerationSnapshot(params.snapshot)
  const workflow = publicGenerationSnapshot(params.workflow) as RenderJsonObject
  const inputs = recipeInputs(snapshot)
  const recipeVersion = params.recipeVersion ?? 1
  const idempotencyKey = await renderTaskIdempotencyKey(snapshot, workflow)
  let recipe
  try {
    recipe = await createRenderRecipe({ name: await stableRecipeName(params.name, snapshot), version: recipeVersion, recipe: workflow, inputs })
  } catch (error) {
    if (isRenderApiUnavailable(error) || !(error instanceof RenderApiError)) throw new ServerRenderApiUnavailableError()
    throw error
  }
  if (!recipe) throw new ServerRenderApiUnavailableError()
  let taskView: RenderTaskView | undefined
  try {
    taskView = await createRenderTask({
      recipeId: recipe.id,
      recipeVersion,
      ...(params.assetId === undefined ? {} : { assetId: params.assetId }),
      ...(params.wardrobeItemVersionId === undefined ? {} : { wardrobeItemVersionId: params.wardrobeItemVersionId }),
      ...(params.outfitVersionId === undefined ? {} : { outfitVersionId: params.outfitVersionId }),
      ...(params.poseAssetId === undefined ? {} : { poseAssetId: params.poseAssetId }),
      ...(params.prompt === undefined ? {} : { prompt: params.prompt }),
      ...(params.seed === undefined ? {} : { seed: params.seed }),
    }, idempotencyKey)
  } catch (error) {
    if (isRenderApiUnavailable(error)) throw new ServerRenderApiUnavailableError()
    throw new ServerRenderTaskUnknownError('Render task submission status is unknown')
  }
  taskView = taskViewOrThrow(taskView, 'Render task creation')
  return {
    idempotencyKey,
    taskView,
    handle: {
      provider: 'comfyui',
      taskId: taskView.task.id,
      recipeId: recipe.id,
      idempotencyKey,
      submittedAt: Date.now(),
    },
  }
}

export async function queryServerRenderTask(taskId: string): Promise<RenderTaskView> {
  return taskViewOrThrow(await getRenderTask(taskId), 'Render task query')
}

export async function reconcileServerRenderTask(taskId: string, promptId?: string, clientId?: string): Promise<RenderTaskView> {
  const view = promptId ? await attachRenderPrompt(taskId, promptId, clientId) : await reconcileRenderTask(taskId)
  return taskViewOrThrow(view, 'Render task reconciliation')
}

export async function waitForServerRenderTask(
  taskId: string,
  options: { signal?: AbortSignal; onProgress?: (view: RenderTaskView) => void; intervalMs?: number } = {},
): Promise<ServerRenderResult> {
  while (true) {
    options.signal?.throwIfAborted()
    const view = await queryServerRenderTask(taskId)
    options.onProgress?.(view)
    const result = getServerRenderResult(view)
    if (result) return result
    if (isRenderTaskTerminal(view)) throw new Error(renderTaskError(view) || '服务器渲染任务未产生结果')
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const abort = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        reject(new DOMException('已停止跟踪，后台任务继续执行', 'AbortError'))
      }
      const complete = () => {
        if (settled) return
        settled = true
        options.signal?.removeEventListener('abort', abort)
        resolve()
      }
      const timer = setTimeout(complete, options.intervalMs ?? 1500)
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) abort()
    })
  }
}

export function getServerRenderResult(view: RenderTaskView): ServerRenderResult | undefined {
  const result = view.results.find((item) => item.status === 'succeeded' && item.assetId)
  if (!result?.assetId) return undefined
  return {
    imageUrl: `/api/assets/${encodeURIComponent(result.assetId)}/content`,
    modelUsed: 'ComfyUI 工作流',
    providerUsed: 'comfyui',
  }
}

export function isRenderApiUnavailable(error: unknown): boolean {
  return error instanceof ServerRenderApiUnavailableError
    || (error instanceof Error && 'status' in error && [404, 503].includes((error as RenderApiError).status))
}

export function isRenderTaskTerminal(view: RenderTaskView): boolean {
  return ['succeeded', 'completed', 'failed', 'cancelled'].includes(view.task.status)
}

export function renderTaskError(view: RenderTaskView): string | undefined {
  if (view.error) return view.error
  if (view.task.status === 'failed') return '服务器渲染任务失败'
  if (view.task.status === 'cancelled') return '服务器渲染任务已取消'
  return undefined
}

export function generationSnapshotForRender(snapshot: GenerationSnapshot): RenderJsonValue {
  return publicGenerationSnapshot(snapshot)
}
