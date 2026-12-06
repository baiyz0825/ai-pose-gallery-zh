import { queryOptions } from '@tanstack/react-query'
import type {
  CreateRenderRecipeRequest,
  CreateRenderTaskRequest,
  RenderDataResponse,
  RenderErrorBody,
  RenderJsonValue,
  RenderQueueResponse,
  RenderQueueStatus,
  RenderRecipe,
  RenderRecipeResponse,
  RenderRecoveryRequest,
  RenderResult,
  RenderResultsResponse,
  RenderTaskListResponse,
  RenderTaskResponse,
  RenderTaskView,
} from '@/types/render'

export class RenderApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly detail?: RenderJsonValue

  constructor(status: number, message: string, code?: string, detail?: RenderJsonValue) {
    super(message)
    this.name = 'RenderApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseBody(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function errorFromBody(status: number, body: unknown): RenderApiError {
  const error = isRecord(body) && isRecord(body.error) ? body.error as RenderErrorBody['error'] : undefined
  const code = typeof error?.code === 'string' ? error.code : undefined
  const message = typeof error?.message === 'string' && error.message.length > 0
    ? error.message
    : `Render request failed (${status})`
  const detail = error?.detail
  return new RenderApiError(status, message, code, detail)
}

export async function requestJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T | undefined> {
  const response = await fetch(input, init)
  if (response.status === 204) return undefined
  const text = await response.text()
  const body = parseBody(text)
  if (!response.ok) throw errorFromBody(response.status, body)
  return body as T | undefined
}

function dataOf<T>(response: RenderDataResponse<T> | undefined): T | undefined {
  return response?.data
}

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' }

function renderTaskPath(taskId: string): string {
  return `/api/render/tasks/${encodeURIComponent(taskId)}`
}

export async function createRenderRecipe(payload: CreateRenderRecipeRequest): Promise<RenderRecipe | undefined> {
  return dataOf(await requestJson<RenderRecipeResponse>('/api/render/recipes', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  }))
}

export async function createRenderTask(payload: CreateRenderTaskRequest, idempotencyKey: string): Promise<RenderTaskView | undefined> {
  return dataOf(await requestJson<RenderTaskResponse>('/api/render/tasks', {
    method: 'POST',
    headers: { ...JSON_HEADERS, 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  }))
}

export async function listRenderTasks(limit = 20, offset = 0): Promise<RenderTaskView[]> {
  const sp = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  return dataOf(await requestJson<RenderTaskListResponse>(`/api/render/tasks?${sp.toString()}`)) ?? []
}

export async function getRenderTask(taskId: string): Promise<RenderTaskView | undefined> {
  return dataOf(await requestJson<RenderTaskResponse>(renderTaskPath(taskId)))
}

export async function getRenderResults(taskId: string): Promise<RenderResult[] | undefined> {
  return dataOf(await requestJson<RenderResultsResponse>(`${renderTaskPath(taskId)}/results`))
}

export async function reconcileRenderTask(taskId: string, recovery?: RenderRecoveryRequest): Promise<RenderTaskView | undefined> {
  const hasRecovery = recovery !== undefined
  return dataOf(await requestJson<RenderTaskResponse>(`${renderTaskPath(taskId)}/reconcile`, {
    method: 'POST',
    ...(hasRecovery ? { headers: JSON_HEADERS, body: JSON.stringify(recovery) } : {}),
  }))
}

export async function cancelRenderTask(taskId: string): Promise<RenderTaskView | undefined> {
  return dataOf(await requestJson<RenderTaskResponse>(`${renderTaskPath(taskId)}/cancel`, {
    method: 'POST',
  }))
}

export async function getRenderQueue(): Promise<RenderQueueStatus> {
  return dataOf(await requestJson<RenderQueueResponse>('/api/render/queue')) ?? {
    online: false,
    runningCount: 0,
    pendingCount: 0,
    comfyUrl: null,
  }
}

export function attachRenderPrompt(taskId: string, promptId: string, clientId?: string): Promise<RenderTaskView | undefined> {
  return reconcileRenderTask(taskId, { promptId, ...(clientId === undefined ? {} : { clientId }) })
}

export const recoverUnknownRenderTask = attachRenderPrompt

export const renderQueryKeys = {
  task: (taskId: string) => ['render', 'task', taskId] as const,
  results: (taskId: string) => ['render', 'task', taskId, 'results'] as const,
  tasks: ['render', 'tasks'] as const,
  queue: ['render', 'queue'] as const,
}

export const renderTaskQuery = (taskId: string) => queryOptions({
  queryKey: renderQueryKeys.task(taskId),
  queryFn: () => getRenderTask(taskId),
})

export const renderResultsQuery = (taskId: string) => queryOptions({
  queryKey: renderQueryKeys.results(taskId),
  queryFn: () => getRenderResults(taskId),
})

export const renderQueueQuery = queryOptions({
  queryKey: renderQueryKeys.queue,
  queryFn: getRenderQueue,
  staleTime: 10_000,
})
