import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { toast } from '@/lib/notifications'
import {
  appSettingsQuery,
  creditsQuery,
  getAvatarGenerateJob,
  referencesQuery,
  startAvatarGenerate,
  updateAppSettings,
} from '@/api/atelier'
import { costumesQuery, isNsfwCostume, isNsfwPose, portraitsQuery, posesQuery } from '@/api/gallery'
import { outfitsQuery } from '@/api/outfits'
import {
  cancelRenderTask,
  createRenderTask,
  getRenderTask,
  listRenderTasks,
  reconcileRenderTask,
  renderQueryKeys,
} from '@/api/render'
import {
  deleteWardrobeImportSession,
  importQueryKeys,
  listWardrobeImportSessions,
  startAsyncWardrobeImport,
  wardrobeCategoriesQuery,
  wardrobeItemsQuery,
} from '@/api/wardrobe'
import type { BoardTransform, CollageMode } from '@/components/atelier/OutfitCollage'
import { computeMannequinLayout } from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import {
  applyOutfitItemToggle,
  getVisibleComposeCategories,
  getWardrobeItemCategory,
  isItemArchived,
} from '@/lib/composeRules'
import { exportAndUploadOutfitComposite } from '@/lib/outfitCanvasExport'
import {
  buildTryOnPromptClient,
  type TryOnScenePresetKey,
} from '@/lib/garmentMeta'
import { portraitStyle, portraitTitle, poseName } from '@/i18n'
import { poseImagePath, referenceImageUrl } from '@/lib/recipeImages'
import { resolveReferenceAssetId } from '@/lib/referenceAssets'
import {
  type ActivePresetCostume,
  buildReferenceChoices,
  type PendingTryOnContext,
  type RequestTryOnOptions,
  type ResolvedReferenceSummary,
  resolvePendingTryOnContext,
} from '@/lib/tryOnHelpers'
import { useStudio } from '@/store/studioStore'
import type { Outfit } from '@/api/outfits'
import type {
  AppSettings,
  AvatarGenerateJobView,
  CreditsOverview,
  RenderDispatchMode,
  TryOnPoseMode,
  UserReferenceItem,
} from '@/types/atelier'
import type { RenderQualityTier, RenderTaskView } from '@/types/render'
import type { SmartImportSessionView, WardrobeItem } from '@/types/wardrobe'

export const QUALITY_META: Record<
  RenderQualityTier,
  { label: string; cost: number; eta: string; desc: string }
> = {
  fast: { label: '快速预览', cost: 1, eta: '约 12 秒', desc: '快速核对版型与色彩比例' },
  standard: { label: '标准画质', cost: 2, eta: '约 25 秒', desc: '日常推荐 · 还原织物垂坠与光影' },
  hd: { label: '杂志高清', cost: 4, eta: '约 45 秒', desc: '细节精修 · 适合收藏与分享' },
}

export type { ActivePresetCostume, PendingTryOnContext, ResolvedReferenceSummary }

export interface TryOnStudioRunState {
  status: 'idle' | 'running' | 'done' | 'failed'
  taskId?: string
  progress: number
  stepText: string
  resultImageUrl: string
  resultAssetId?: string
  resultId?: string
  seed: string
  errorMessage?: string
  sourceOutfitId?: string
  sourceOutfitVersionId?: string
}

const DEFAULT_SETTINGS: AppSettings = {
  defaultPortraitRef: 'builtin:f71f980dde3',
  defaultPoseRef: 'builtin:full_single_P015_front',
  quality: 'standard',
  renderDispatchMode: 'background',
  weeklyBudget: 30,
  vlmEndpoint: '',
  comfyEndpoint: '',
  notifyDone: true,
  notifyIdle: true,
}

const DEFAULT_CREDITS: CreditsOverview = {
  weekKey: '',
  weeklyBudget: 30,
  usedCredits: 0,
  remainingCredits: 30,
  recentLedger: [],
}

interface AtelierContextValue {
  wardrobe: WardrobeItem[]
  activeWardrobe: WardrobeItem[]
  categories: string[]
  outfitCount: number
  presetOutfitCount: number
  totalOutfitCount: number
  settings: AppSettings
  credits: CreditsOverview
  remainingCredits: number
  weeklyBudget: number
  userReferences: UserReferenceItem[]
  favoriteRefKeys: string[]
  portraitChoices: ResolvedReferenceSummary[]
  poseChoices: ResolvedReferenceSummary[]
  activePortraitRef: ResolvedReferenceSummary | null
  activePoseRef: ResolvedReferenceSummary | null
  overridePortraitRefKey: string | null
  overridePoseRefKey: string | null
  setOverridePortraitRefKey: (refKey: string | null) => void
  setOverridePoseRefKey: (refKey: string | null) => void
  selectedQuality: RenderQualityTier
  setSelectedQuality: (q: RenderQualityTier) => void
  selectedScenePreset: TryOnScenePresetKey
  setSelectedScenePreset: (preset: TryOnScenePresetKey) => void
  selectedPoseMode: TryOnPoseMode
  setSelectedPoseMode: (mode: TryOnPoseMode) => void
  outfits: Outfit[]
  selectedIds: string[]
  activeItems: WardrobeItem[]
  lockedIds: string[]
  composeMode: CollageMode
  setComposeMode: (m: CollageMode) => void
  boardTransforms: Record<string, BoardTransform>
  setBoardTransforms: React.Dispatch<React.SetStateAction<Record<string, BoardTransform>>>
  canUndo: boolean
  undoCompose: () => void
  toggleLock: (id: string) => void
  toggleItemInOutfit: (item: WardrobeItem) => void
  applySelection: (
    itemIds: string[],
    options?: { outfitId?: string; outfitVersionId?: string; recordHistory?: boolean },
  ) => void
  sourceOutfitId?: string
  sourceOutfitVersionId?: string
  activePresetCostume: ActivePresetCostume | null
  applyPresetCostume: (preset: ActivePresetCostume | null) => void
  clearPresetCostume: () => void
  confirmTryOnOpen: boolean
  setConfirmTryOnOpen: (open: boolean) => void
  tweakTryOnInStudio: () => void
  pendingTryOn: PendingTryOnContext | null
  requestTryOn: (options?: RequestTryOnOptions) => void
  studioRun: TryOnStudioRunState
  setStudioRun: React.Dispatch<React.SetStateAction<TryOnStudioRunState>>
  submittingTryOn: boolean
  renderTasks: RenderTaskView[]
  activeRenderCount: number
  unreadCompletedCount: number
  clearUnreadCompleted: () => void
  taskDrawerOpen: boolean
  setTaskDrawerOpen: (open: boolean) => void
  openTaskPreview: (task: RenderTaskView) => void
  loadTaskById: (taskId: string) => Promise<void>
  cancelRenderTaskById: (taskId: string) => Promise<void>
  refreshRenderTasks: () => Promise<RenderTaskView[]>
  importSessions: SmartImportSessionView[]
  activeImportCount: number
  readyImportCount: number
  reviewImportSessionId: string | null
  foregroundImportSessionId: string | null
  openImportReview: (sessionId: string) => void
  closeImportReview: () => void
  refreshImportSessions: () => Promise<SmartImportSessionView[]>
  startImportSessionJob: (
    assetIds: string[],
    options?: { mode?: 'foreground' | 'background'; autoStandardize?: boolean },
  ) => Promise<SmartImportSessionView>
  moveForegroundImportToBackground: (sessionId?: string) => void
  dismissImportSession: (sessionId: string) => Promise<void>
  avatarJob: AvatarGenerateJobView | null
  startAvatarGenerationJob: (payload: Parameters<typeof startAvatarGenerate>[0]) => Promise<void>
  startAiTryOn: (options?: {
    quality?: RenderQualityTier
    prompt?: string
    seed?: number
    items?: WardrobeItem[]
    outfitId?: string
    outfitVersionId?: string
    presetCostume?: ActivePresetCostume | null
    dispatchMode?: RenderDispatchMode
  }) => Promise<void>
  cancelActiveRender: () => Promise<void>
  resumeLatestRenderTask: () => Promise<void>
  updateAtelierSettings: (patch: Partial<AppSettings>) => Promise<void>
}

const AtelierContext = createContext<AtelierContextValue | null>(null)

export function AtelierProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { safeMode } = useStudio()

  const wardrobeQueryRes = useQuery({ ...wardrobeItemsQuery(false), retry: false })
  const categoriesQueryRes = useQuery({ ...wardrobeCategoriesQuery, retry: false })
  const outfitsQueryRes = useQuery({ ...outfitsQuery, retry: false })
  const settingsQueryRes = useQuery({ ...appSettingsQuery, retry: false })
  const creditsQueryRes = useQuery({ ...creditsQuery, retry: false })
  const referencesQueryRes = useQuery({ ...referencesQuery(), retry: false })
  const builtinPortraitsRes = useQuery({ ...portraitsQuery, retry: false })
  const builtinPosesRes = useQuery({ ...posesQuery, retry: false })
  const builtinCostumesRes = useQuery({ ...costumesQuery, retry: false })
  const renderTasksQueryRes = useQuery({
    queryKey: renderQueryKeys.tasks,
    queryFn: () => listRenderTasks(24, 0),
    retry: false,
    staleTime: 10_000,
  })
  const renderTasks = useMemo(() => renderTasksQueryRes.data ?? [], [renderTasksQueryRes.data])

  const importSessionsQueryRes = useQuery({
    queryKey: importQueryKeys.sessions,
    queryFn: () => listWardrobeImportSessions(20),
    retry: false,
    staleTime: 5_000,
  })
  const importSessions = useMemo(() => importSessionsQueryRes.data ?? [], [importSessionsQueryRes.data])

  const wardrobe = useMemo(() => wardrobeQueryRes.data ?? [], [wardrobeQueryRes.data])
  const activeWardrobe = useMemo(() => wardrobe.filter((item) => !isItemArchived(item)), [wardrobe])
  const categories = useMemo(
    () => getVisibleComposeCategories(categoriesQueryRes.data ?? [], wardrobe),
    [categoriesQueryRes.data, wardrobe],
  )
  const outfitCount = outfitsQueryRes.data?.length ?? 0
  const presetOutfitCount = useMemo(() => {
    const raw = builtinCostumesRes.data ?? []
    return safeMode ? raw.filter((c) => !isNsfwCostume(c)).length : raw.length
  }, [builtinCostumesRes.data, safeMode])
  const totalOutfitCount = outfitCount + presetOutfitCount
  const settings = settingsQueryRes.data ?? DEFAULT_SETTINGS
  const credits = creditsQueryRes.data ?? DEFAULT_CREDITS
  const remainingCredits = credits.remainingCredits
  const weeklyBudget = credits.weeklyBudget || settings.weeklyBudget

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [lockedIds, setLockedIds] = useState<string[]>([])
  const [history, setHistory] = useState<string[][]>([])
  const [histIdx, setHistIdx] = useState(-1)
  const [composeMode, setComposeMode] = useState<CollageMode>('mannequin')
  const [boardTransforms, setBoardTransforms] = useState<Record<string, BoardTransform>>({})
  const [sourceOutfitId, setSourceOutfitId] = useState<string | undefined>(undefined)
  const [sourceOutfitVersionId, setSourceOutfitVersionId] = useState<string | undefined>(undefined)
  const [activePresetCostume, setActivePresetCostume] = useState<ActivePresetCostume | null>(null)
  const initializedSelectionRef = useRef(false)

  // Seed initial valid compose selection once wardrobe arrives
  useEffect(() => {
    if (initializedSelectionRef.current || activeWardrobe.length === 0) return
    initializedSelectionRef.current = true
    let initialIds: string[] = []
    const firstOutfit = outfitsQueryRes.data?.[0]
    if (firstOutfit?.currentVersion?.members?.length) {
      const memberItemIds = firstOutfit.currentVersion.members
        .map((m) => m.wardrobeItemId)
        .filter((id): id is string => Boolean(id && activeWardrobe.some((w) => w.id === id)))
      if (memberItemIds.length > 0) {
        initialIds = memberItemIds
        setSourceOutfitId(firstOutfit.id)
        setSourceOutfitVersionId(firstOutfit.currentVersion.id)
      }
    }
    if (initialIds.length === 0) {
      const picked: string[] = []
      const usedCats = new Set<string>()
      for (const item of activeWardrobe) {
        const cat = getWardrobeItemCategory(item)
        if (usedCats.has(cat)) continue
        if (cat === '连衣裙' && (usedCats.has('上衣') || usedCats.has('下装'))) continue
        if ((cat === '上衣' || cat === '下装') && usedCats.has('连衣裙')) continue
        usedCats.add(cat)
        picked.push(item.id)
        if (picked.length >= 5) break
      }
      initialIds = picked
    }
    setSelectedIds(initialIds)
    setHistory([initialIds])
    setHistIdx(0)
  }, [activeWardrobe, outfitsQueryRes.data])

  const activeItems = useMemo(
    () =>
      selectedIds
        .map((id) => activeWardrobe.find((item) => item.id === id))
        .filter((item): item is WardrobeItem => Boolean(item)),
    [selectedIds, activeWardrobe],
  )

  const pushSelection = useCallback(
    (next: string[]) => {
      setSelectedIds(next)
      setHistory((prev) => {
        const base = histIdx >= 0 ? prev.slice(0, histIdx + 1) : []
        const updated = [...base, next].slice(-16)
        setHistIdx(updated.length - 1)
        return updated
      })
    },
    [histIdx],
  )

  const applyPresetCostume = useCallback((preset: ActivePresetCostume | null) => {
    setActivePresetCostume(preset)
    if (preset) {
      setSourceOutfitId(undefined)
      setSourceOutfitVersionId(undefined)
    }
  }, [])

  const clearPresetCostume = useCallback(() => {
    setActivePresetCostume(null)
  }, [])

  const applySelection = useCallback(
    (
      itemIds: string[],
      options?: { outfitId?: string; outfitVersionId?: string; recordHistory?: boolean },
    ) => {
      const validIds = itemIds.filter((id) => activeWardrobe.some((item) => item.id === id))
      setActivePresetCostume(null)
      setSourceOutfitId(options?.outfitId)
      setSourceOutfitVersionId(options?.outfitVersionId)
      if (options?.recordHistory === false) {
        setSelectedIds(validIds)
      } else {
        pushSelection(validIds)
      }
      const nextItems = validIds
        .map((id) => activeWardrobe.find((w) => w.id === id))
        .filter((g): g is WardrobeItem => Boolean(g))
      setBoardTransforms(computeMannequinLayout(nextItems))
    },
    [activeWardrobe, pushSelection],
  )

  const undoCompose = useCallback(() => {
    if (histIdx <= 0) return
    const nextIdx = histIdx - 1
    const restored = history[nextIdx]
    if (!restored) return
    setHistIdx(nextIdx)
    setSelectedIds(restored)
    setSourceOutfitId(undefined)
    setSourceOutfitVersionId(undefined)
    toast.success(t('已撤销上一步'))
  }, [histIdx, history])

  const toggleLock = useCallback((id: string) => {
    setLockedIds((prev) => {
      const has = prev.includes(id)
      toast.success(has ? t('已解锁该单品') : t('已锁定，智能换搭将保留它'))
      return has ? prev.filter((x) => x !== id) : [...prev, id]
    })
  }, [])

  const toggleItemInOutfit = useCallback(
    (item: WardrobeItem) => {
      const { nextIds, reason } = applyOutfitItemToggle(selectedIds, item, activeWardrobe, {
        minOne: true,
      })
      if (reason === 'min_one') {
        toast.info(t('至少保留一件单品'))
        return
      }
      if (reason === 'removed') {
        setLockedIds((l) => l.filter((id) => id !== item.id))
      } else if (reason === 'dress_replaced_separates') {
        toast.info(t('已切换连衣裙，自动收起上下装'))
      }
      setActivePresetCostume(null)
      setSourceOutfitId(undefined)
      setSourceOutfitVersionId(undefined)
      pushSelection(nextIds)
    },
    [selectedIds, activeWardrobe, pushSelection],
  )

  // Reference Choices (User uploads + Built-in gallery items)
  const userReferences = referencesQueryRes.data?.items ?? []
  const favoriteRefKeys = referencesQueryRes.data?.favoriteKeys ?? []
  const [overridePortraitRefKey, setOverridePortraitRefKey] = useState<string | null>(null)
  const [overridePoseRefKey, setOverridePoseRefKey] = useState<string | null>(null)

  const portraitChoices = useMemo<ResolvedReferenceSummary[]>(() => {
    const userItems = userReferences
      .filter((r) => r.kind === 'portraits')
      .map((r) => ({
        refKey: `user:${r.id}`,
        title: r.title,
        imageUrl: r.assetContentUrl,
        assetId: r.assetId,
        userReference: r,
      }))
    return buildReferenceChoices({
      userChoices: userItems,
      builtinPool: builtinPortraitsRes.data ?? [],
      mapBuiltin: (p) => ({
        refKey: `builtin:${p.id}`,
        title: `${portraitStyle(p)} · ${portraitTitle(p)}`,
        imageUrl: referenceImageUrl(p.原图 || p.缩略图),
      }),
      defaultRefKey: settings.defaultPortraitRef,
      overrideRefKey: overridePortraitRefKey,
    })
  }, [
    userReferences,
    builtinPortraitsRes.data,
    settings.defaultPortraitRef,
    overridePortraitRefKey,
  ])

  const [selectedQuality, setSelectedQuality] = useState<RenderQualityTier>(settings.quality)
  const [selectedScenePreset, setSelectedScenePreset] = useState<TryOnScenePresetKey>('极简棚拍')
  const [selectedPoseMode, setSelectedPoseMode] = useState<TryOnPoseMode>('dwpose')

  const poseChoices = useMemo<ResolvedReferenceSummary[]>(() => {
    const userItems = userReferences
      .filter((r) => r.kind === 'poses')
      .map((r) => ({
        refKey: `user:${r.id}`,
        title: r.title,
        imageUrl: r.assetContentUrl,
        assetId: r.assetId,
        userReference: r,
      }))
    const allPoses = builtinPosesRes.data?.items ?? []
    const visiblePoses = safeMode ? allPoses.filter((p) => !isNsfwPose(p)) : allPoses
    return buildReferenceChoices({
      userChoices: userItems,
      builtinPool: visiblePoses,
      overridePool: allPoses,
      mapBuiltin: (p) => ({
        refKey: `builtin:${p.id}`,
        title: `${poseName(p)} · ${p.角度}`,
        imageUrl: referenceImageUrl(poseImagePath(p, selectedPoseMode === 'dwpose')),
      }),
      defaultRefKey: settings.defaultPoseRef,
      overrideRefKey: overridePoseRefKey,
    })
  }, [
    userReferences,
    builtinPosesRes.data,
    settings.defaultPoseRef,
    overridePoseRefKey,
    selectedPoseMode,
    safeMode,
  ])

  useEffect(() => {
    setSelectedQuality(settings.quality)
  }, [settings.quality])

  const activePortraitRef = useMemo(() => {
    const targetKey = overridePortraitRefKey ?? settings.defaultPortraitRef
    return portraitChoices.find((c) => c.refKey === targetKey) ?? portraitChoices[0] ?? null
  }, [overridePortraitRefKey, settings.defaultPortraitRef, portraitChoices])

  const activePoseRef = useMemo(() => {
    const targetKey = overridePoseRefKey ?? settings.defaultPoseRef
    return poseChoices.find((c) => c.refKey === targetKey) ?? poseChoices[0] ?? null
  }, [overridePoseRefKey, settings.defaultPoseRef, poseChoices])

  // Global TryOnConfirmSheet, Background Render Queue & Completion Notifications
  const [confirmTryOnOpen, setConfirmTryOnOpen] = useState(false)
  const [pendingTryOn, setPendingTryOn] = useState<PendingTryOnContext | null>(null)
  const [submittingTryOn, setSubmittingTryOn] = useState(false)
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false)
  const [unreadCompletedCount, setUnreadCompletedCount] = useState(0)
  const [avatarJob, setAvatarJob] = useState<AvatarGenerateJobView | null>(null)
  const [studioRun, setStudioRun] = useState<TryOnStudioRunState>({
    status: 'idle',
    progress: 0,
    stepText: '准备就绪',
    resultImageUrl: '',
    seed: String(Math.floor(100000 + Math.random() * 899999)),
  })
  const studioRunRef = useRef(studioRun)
  studioRunRef.current = studioRun
  const pollTimerRef = useRef<number | null>(null)
  const avatarTimerRef = useRef<number | null>(null)
  const importPollTimerRef = useRef<number | null>(null)
  const knownActiveIdsRef = useRef<Set<string>>(new Set())
  const notifiedIdsRef = useRef<Set<string>>(new Set())
  const knownActiveImportIdsRef = useRef<Set<string>>(new Set())
  const notifiedImportIdsRef = useRef<Set<string>>(new Set())
  const openTaskPreviewRef = useRef<(task: RenderTaskView) => void>(() => {})

  const [reviewImportSessionId, setReviewImportSessionId] = useState<string | null>(null)
  const [foregroundImportSessionId, setForegroundImportSessionId] = useState<string | null>(null)
  const foregroundImportSessionIdRef = useRef<string | null>(null)
  foregroundImportSessionIdRef.current = foregroundImportSessionId
  const reviewImportSessionIdRef = useRef<string | null>(null)
  reviewImportSessionIdRef.current = reviewImportSessionId

  const clearUnreadCompleted = useCallback(() => setUnreadCompletedCount(0), [])

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const stopImportPolling = useCallback(() => {
    if (importPollTimerRef.current !== null) {
      window.clearInterval(importPollTimerRef.current)
      importPollTimerRef.current = null
    }
  }, [])

  const stopAvatarPolling = useCallback(() => {
    if (avatarTimerRef.current !== null) {
      window.clearInterval(avatarTimerRef.current)
      avatarTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      stopPolling()
      stopImportPolling()
      stopAvatarPolling()
    }
  }, [stopPolling, stopImportPolling, stopAvatarPolling])

  const openImportReview = useCallback((sessionId: string) => {
    setReviewImportSessionId(sessionId)
    setUnreadCompletedCount(0)
    setTaskDrawerOpen(false)
  }, [])

  const closeImportReview = useCallback(() => {
    setReviewImportSessionId(null)
  }, [])

  const notifyImportCompletion = useCallback(
    (session: SmartImportSessionView) => {
      if (notifiedImportIdsRef.current.has(session.sessionId)) return
      notifiedImportIdsRef.current.add(session.sessionId)

      if (foregroundImportSessionIdRef.current === session.sessionId) {
        setForegroundImportSessionId(null)
        openImportReview(session.sessionId)
        toast.success(t('识别与白底优化完成，已展开详情'))
        return
      }

      if (reviewImportSessionIdRef.current !== session.sessionId) {
        setUnreadCompletedCount((c) => c + 1)
      }
      if (settings.notifyDone === false) return
      toast.success(t('衣物录入识别完成（共 {n} 件）', { n: session.drafts.length }), {
        duration: 12000,
        action: {
          label: t('查看详情'),
          onClick: () => openImportReview(session.sessionId),
        },
      })
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        document.hidden
      ) {
        try {
          const n = new Notification(t('ATELIER 衣物智能识别已完成'), {
            body: t('共识别 {n} 件单品，点击查看详情并确认入库', { n: session.drafts.length }),
          })
          n.onclick = () => {
            window.focus()
            openImportReview(session.sessionId)
            n.close()
          }
        } catch {
          // Ignore browser Notification failures
        }
      }
    },
    [openImportReview, settings.notifyDone],
  )

  const refreshImportSessions = useCallback(async (): Promise<SmartImportSessionView[]> => {
    const list = await listWardrobeImportSessions(20)
    queryClient.setQueryData(importQueryKeys.sessions, list)
    for (const s of list) {
      const running = s.status === 'pending' || s.progress.running > 0
      if (running) {
        knownActiveImportIdsRef.current.add(s.sessionId)
      } else if (knownActiveImportIdsRef.current.has(s.sessionId)) {
        knownActiveImportIdsRef.current.delete(s.sessionId)
        if (s.status === 'failed') {
          if (foregroundImportSessionIdRef.current === s.sessionId) {
            setForegroundImportSessionId(null)
          }
          toast.error(s.error || t('衣物智能识别失败'))
        } else if (s.status === 'analyzed') {
          notifyImportCompletion(s)
        }
      }
    }
    return list
  }, [notifyImportCompletion, queryClient])

  const importTickRunningRef = useRef(false)
  const ensureImportPolling = useCallback(() => {
    if (importPollTimerRef.current !== null) return
    const runTick = async () => {
      if (importTickRunningRef.current) return
      importTickRunningRef.current = true
      try {
        const list = await refreshImportSessions()
        const stillRunning = list.some((s) => s.status === 'pending' || s.progress.running > 0)
        if (!stillRunning) {
          stopImportPolling()
        }
      } catch {
        // Keep polling on transient network error
      } finally {
        importTickRunningRef.current = false
      }
    }
    void runTick()
    importPollTimerRef.current = window.setInterval(() => {
      void runTick()
    }, 2500)
  }, [refreshImportSessions, stopImportPolling])

  useEffect(() => {
    const active = importSessions.filter((s) => s.status === 'pending' || s.progress.running > 0)
    if (active.length > 0) {
      for (const s of active) {
        knownActiveImportIdsRef.current.add(s.sessionId)
      }
      ensureImportPolling()
    }
  }, [importSessions, ensureImportPolling])

  const startImportSessionJob = useCallback(
    async (
      assetIds: string[],
      options?: { mode?: 'foreground' | 'background'; autoStandardize?: boolean },
    ): Promise<SmartImportSessionView> => {
      const mode = options?.mode ?? 'foreground'
      const session = await startAsyncWardrobeImport(assetIds, {
        autoStandardize: options?.autoStandardize ?? true,
      })
      knownActiveImportIdsRef.current.add(session.sessionId)
      if (mode === 'foreground') {
        setForegroundImportSessionId(session.sessionId)
      } else {
        setForegroundImportSessionId(null)
        toast.info(t('已加入后台智能录入队列，完成后将弹窗提醒'), {
          action: {
            label: t('查看队列'),
            onClick: () => setTaskDrawerOpen(true),
          },
        })
      }
      await refreshImportSessions()
      const stillRunning = session.status === 'pending' || session.progress.running > 0
      if (stillRunning) {
        ensureImportPolling()
      } else if (session.status === 'analyzed' && mode === 'foreground') {
        notifyImportCompletion(session)
      }
      return session
    },
    [ensureImportPolling, notifyImportCompletion, refreshImportSessions],
  )

  const moveForegroundImportToBackground = useCallback((sessionId?: string) => {
    setForegroundImportSessionId((prev) => {
      if (!sessionId || prev === sessionId) return null
      return prev
    })
    toast.info(t('已转入后台队列继续处理，完成后将弹窗通知'))
  }, [])

  const dismissImportSession = useCallback(
    async (sessionId: string) => {
      knownActiveImportIdsRef.current.delete(sessionId)
      if (foregroundImportSessionIdRef.current === sessionId) {
        setForegroundImportSessionId(null)
      }
      if (reviewImportSessionIdRef.current === sessionId) {
        setReviewImportSessionId(null)
      }
      try {
        await deleteWardrobeImportSession(sessionId)
      } catch {
        // Session may already be removed or uncommitted fallback
      }
      await refreshImportSessions()
    },
    [refreshImportSessions],
  )

  const extractTaskMeta = useCallback((view: RenderTaskView) => {
    const result = view.results.find((r) => r.assetId)
    const resultUrl = result?.assetId ? `/api/assets/${encodeURIComponent(result.assetId)}/content` : ''
    const snapshot = (view.task.snapshot ?? {}) as Record<string, unknown>
    const persisted =
      snapshot.persisted && typeof snapshot.persisted === 'object'
        ? (snapshot.persisted as Record<string, unknown>)
        : undefined
    const persistedParams =
      persisted?.parameters && typeof persisted.parameters === 'object'
        ? (persisted.parameters as Record<string, unknown>)
        : undefined
    const jobWorkflow =
      view.job?.workflow && typeof view.job.workflow === 'object'
        ? (view.job.workflow as Record<string, unknown>)
        : undefined
    const node14 =
      jobWorkflow?.['14'] && typeof jobWorkflow['14'] === 'object'
        ? (jobWorkflow['14'] as Record<string, unknown>)
        : undefined
    const node14Inputs =
      node14?.inputs && typeof node14.inputs === 'object'
        ? (node14.inputs as Record<string, unknown>)
        : undefined
    const rawSeed = snapshot.seed ?? persistedParams?.seed ?? node14Inputs?.seed
    const seedVal =
      typeof rawSeed === 'number' || (typeof rawSeed === 'string' && rawSeed.trim() !== '')
        ? String(rawSeed)
        : undefined
    const sourceOutfitIdFromSnap =
      typeof snapshot.outfitId === 'string' ? snapshot.outfitId : undefined
    return { result, resultUrl, seedVal, sourceOutfitIdFromSnap }
  }, [])

  const applyTaskViewToState = useCallback(
    (view: RenderTaskView) => {
      const status = view.task.status
      const { result, resultUrl, seedVal, sourceOutfitIdFromSnap } = extractTaskMeta(view)

      if (status === 'succeeded' || status === 'completed') {
        setStudioRun((prev) => ({
          ...prev,
          status: 'done',
          taskId: view.task.id,
          progress: 100,
          stepText: '真人试穿成片已生成',
          resultImageUrl: resultUrl || prev.resultImageUrl,
          resultAssetId: result?.assetId ?? prev.resultAssetId,
          resultId: result?.id ?? prev.resultId,
          seed: seedVal || prev.seed,
          sourceOutfitId: sourceOutfitIdFromSnap ?? prev.sourceOutfitId,
          errorMessage: undefined,
        }))
        void queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] })
        void queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
        void queryClient.invalidateQueries({ queryKey: renderQueryKeys.tasks })
      } else if (status === 'failed') {
        setStudioRun((prev) => ({
          ...prev,
          status: 'failed',
          taskId: view.task.id,
          progress: 0,
          stepText: '试穿生成失败',
          errorMessage: view.error || 'ComfyUI 试穿任务执行失败',
        }))
        void queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] })
        void queryClient.invalidateQueries({ queryKey: renderQueryKeys.tasks })
      } else if (status === 'cancelled') {
        setStudioRun((prev) => ({
          ...prev,
          status: 'idle',
          taskId: undefined,
          progress: 0,
          stepText: '已取消本次任务',
        }))
        void queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] })
        void queryClient.invalidateQueries({ queryKey: renderQueryKeys.tasks })
      } else {
        setStudioRun((prev) => ({
          ...prev,
          status: 'running',
          taskId: view.task.id,
          progress:
            status === 'pending'
              ? Math.max(12, prev.progress)
              : status === 'queued'
                ? Math.max(24, Math.min(48, prev.progress + 4))
                : Math.max(48, Math.min(92, prev.progress + 7)),
          stepText:
            status === 'pending'
              ? '任务已排队，等待前序任务完成…'
              : status === 'queued'
                ? '正在提交至 ComfyUI 试穿管线…'
                : '正在渲染真实面料纹理与自然棚拍光…',
          seed: seedVal || prev.seed,
        }))
      }
    },
    [extractTaskMeta, queryClient],
  )

  const openTaskPreview = useCallback(
    (task: RenderTaskView) => {
      applyTaskViewToState(task)
      setUnreadCompletedCount(0)
      setTaskDrawerOpen(false)
      void navigate({ to: '/studio', search: { taskId: task.task.id } })
    },
    [applyTaskViewToState, navigate],
  )
  openTaskPreviewRef.current = openTaskPreview

  const notifyRenderCompletion = useCallback(
    (view: RenderTaskView) => {
      if (notifiedIdsRef.current.has(view.task.id)) return
      notifiedIdsRef.current.add(view.task.id)
      const onSamePreview =
        window.location.pathname === '/studio' && studioRunRef.current.taskId === view.task.id
      if (!onSamePreview) {
        setUnreadCompletedCount((c) => c + 1)
      }
      if (settings.notifyDone === false) return
      toast.success(t('AI 试穿成片已就绪'), {
        duration: 8000,
        action: {
          label: t('立即查看'),
          onClick: () => openTaskPreviewRef.current(view),
        },
      })
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        document.hidden
      ) {
        try {
          const n = new Notification(t('ATELIER 试穿成片已就绪'), {
            body: t('点击即可打开预览本次成片效果'),
          })
          n.onclick = () => {
            window.focus()
            openTaskPreviewRef.current(view)
            n.close()
          }
        } catch {
          // Ignore browser Notification failures
        }
      }
    },
    [settings.notifyDone],
  )

  const refreshRenderTasks = useCallback(async (): Promise<RenderTaskView[]> => {
    const list = await listRenderTasks(24, 0)
    queryClient.setQueryData(renderQueryKeys.tasks, list)
    for (const item of list) {
      if (['pending', 'queued', 'running'].includes(item.task.status)) {
        knownActiveIdsRef.current.add(item.task.id)
      } else if (
        (item.task.status === 'succeeded' || item.task.status === 'completed') &&
        knownActiveIdsRef.current.has(item.task.id)
      ) {
        knownActiveIdsRef.current.delete(item.task.id)
        notifyRenderCompletion(item)
      }
    }
    return list
  }, [notifyRenderCompletion, queryClient])

  const reconcileTickRunningRef = useRef(false)
  const ensureBackgroundPolling = useCallback(() => {
    if (pollTimerRef.current !== null) return
    const runTick = async () => {
      if (reconcileTickRunningRef.current) return
      reconcileTickRunningRef.current = true
      try {
        const currentList =
          (queryClient.getQueryData<RenderTaskView[]>(renderQueryKeys.tasks) ?? [])
        const activeList = currentList.filter((item) =>
          ['pending', 'queued', 'running'].includes(item.task.status),
        )
        if (activeList.length === 0) {
          stopPolling()
          return
        }
        for (const item of activeList) {
          knownActiveIdsRef.current.add(item.task.id)
          try {
            const updated = await reconcileRenderTask(item.task.id)
            if (!updated) continue
            if (updated.task.id === studioRunRef.current.taskId) {
              applyTaskViewToState(updated)
            }
            if (updated.task.status === 'succeeded' || updated.task.status === 'completed') {
              knownActiveIdsRef.current.delete(updated.task.id)
              notifyRenderCompletion(updated)
            } else if (updated.task.status === 'failed') {
              knownActiveIdsRef.current.delete(updated.task.id)
              if (settings.notifyDone !== false) {
                toast.error(updated.error || t('后台试穿任务失败'))
              }
            }
          } catch {
            // Keep polling quietly on transient errors
          }
        }
        await refreshRenderTasks()
      } finally {
        reconcileTickRunningRef.current = false
      }
    }
    void runTick()
    pollTimerRef.current = window.setInterval(() => {
      void runTick()
    }, 2000)
  }, [applyTaskViewToState, notifyRenderCompletion, queryClient, refreshRenderTasks, settings.notifyDone, stopPolling])

  // Start background tracking automatically if loaded renderTasks already have active jobs
  useEffect(() => {
    const hasActive = renderTasks.some((t) =>
      ['pending', 'queued', 'running'].includes(t.task.status),
    )
    if (hasActive) {
      for (const item of renderTasks) {
        if (['pending', 'queued', 'running'].includes(item.task.status)) {
          knownActiveIdsRef.current.add(item.task.id)
        }
      }
      ensureBackgroundPolling()
    }
  }, [renderTasks, ensureBackgroundPolling])

  const loadTaskById = useCallback(
    async (taskId: string) => {
      try {
        const cached = renderTasks.find((t) => t.task.id === taskId)
        const view = cached && cached.results.length > 0 ? cached : await getRenderTask(taskId)
        if (view) {
          applyTaskViewToState(view)
          if (['pending', 'queued', 'running'].includes(view.task.status)) {
            knownActiveIdsRef.current.add(view.task.id)
            ensureBackgroundPolling()
          }
        }
      } catch {
        // Ignore missing task ID
      }
    },
    [applyTaskViewToState, ensureBackgroundPolling, renderTasks],
  )

  const resumeLatestRenderTask = useCallback(async () => {
    try {
      const tasks = await refreshRenderTasks()
      const active = tasks.find((item) =>
        ['pending', 'queued', 'running'].includes(item.task.status),
      )
      if (active) {
        applyTaskViewToState(active)
        ensureBackgroundPolling()
      }
    } catch {
      // Ignore if backend has no tasks or offline
    }
  }, [applyTaskViewToState, ensureBackgroundPolling, refreshRenderTasks])

  const startAvatarGenerationJob = useCallback(
    async (payload: Parameters<typeof startAvatarGenerate>[0]) => {
      stopAvatarPolling()
      const job = await startAvatarGenerate(payload)
      setAvatarJob(job)
      avatarTimerRef.current = window.setInterval(async () => {
        try {
          const latest = await getAvatarGenerateJob(job.jobId)
          setAvatarJob(latest)
          if (latest.status === 'done') {
            stopAvatarPolling()
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey }),
              queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
            ])
            toast.success(t('专属全身身材底图已生成并设为默认'), {
              duration: 8000,
              action: {
                label: t('查看底图'),
                onClick: () => void navigate({ to: '/settings' }),
              },
            })
          } else if (latest.status === 'failed') {
            stopAvatarPolling()
            toast.error(latest.error || t('生成全身底图失败'))
          }
        } catch {
          stopAvatarPolling()
          setAvatarJob((prev) => (prev ? { ...prev, status: 'failed' } : null))
        }
      }, 2500)
    },
    [navigate, queryClient, stopAvatarPolling],
  )

  const handleSetConfirmTryOnOpen = useCallback((open: boolean) => {
    setConfirmTryOnOpen(open)
    if (!open) {
      setPendingTryOn(null)
    }
  }, [])

  const tweakTryOnInStudio = useCallback(() => {
    if (pendingTryOn?.presetCostume) {
      applyPresetCostume(pendingTryOn.presetCostume)
    } else if (pendingTryOn) {
      applySelection(
        pendingTryOn.items.map((i) => i.id),
        {
          outfitId: pendingTryOn.outfitId,
          outfitVersionId: pendingTryOn.outfitVersionId,
          recordHistory: false,
        },
      )
    }
    setConfirmTryOnOpen(false)
    setPendingTryOn(null)
    void navigate({ to: '/studio' })
  }, [applyPresetCostume, applySelection, navigate, pendingTryOn])

  const requestTryOn = useCallback(
    (options?: RequestTryOnOptions) => {
      const resolved = resolvePendingTryOnContext(options, {
        activeItems,
        activeWardrobe,
        sourceOutfitId,
        sourceOutfitVersionId,
        activePresetCostume,
        outfits: outfitsQueryRes.data ?? [],
      })
      if (resolved.items.length === 0 && !resolved.presetCostume) {
        toast.info(t('请先在搭配台选择至少一件衣物'))
        return
      }
      setPendingTryOn(resolved)
      setConfirmTryOnOpen(true)
    },
    [
      activeItems,
      activePresetCostume,
      activeWardrobe,
      outfitsQueryRes.data,
      sourceOutfitId,
      sourceOutfitVersionId,
    ],
  )

  const startAiTryOn = useCallback(
    async (options?: {
      quality?: RenderQualityTier
      prompt?: string
      seed?: number
      items?: WardrobeItem[]
      outfitId?: string
      outfitVersionId?: string
      presetCostume?: ActivePresetCostume | null
      dispatchMode?: RenderDispatchMode
    }) => {
      const q = options?.quality ?? selectedQuality
      const cost = QUALITY_META[q].cost
      if (remainingCredits < cost) {
        toast.error(t('本周算力余额不足，可在设置中调整预算'))
        return
      }
      const pendingSnap = pendingTryOn
      const resolved =
        options?.items !== undefined || options?.presetCostume !== undefined
          ? resolvePendingTryOnContext(
              {
                items: options.items,
                outfitId: options.outfitId,
                outfitVersionId: options.outfitVersionId,
                presetCostume: options.presetCostume ?? undefined,
              },
              {
                activeItems,
                activeWardrobe,
                sourceOutfitId,
                sourceOutfitVersionId,
                activePresetCostume,
                outfits: outfitsQueryRes.data ?? [],
              },
            )
          : pendingSnap
            ? pendingSnap
            : resolvePendingTryOnContext(
                {
                  outfitId: options?.outfitId,
                  outfitVersionId: options?.outfitVersionId,
                },
                {
                  activeItems,
                  activeWardrobe,
                  sourceOutfitId,
                  sourceOutfitVersionId,
                  activePresetCostume,
                  outfits: outfitsQueryRes.data ?? [],
                },
              )

      const items = resolved.items
      const preset = resolved.presetCostume ?? null
      if (items.length === 0 && !preset) {
        toast.error(t('请先选择要试穿的衣物'))
        return
      }
      if (!activePortraitRef || !activePoseRef) {
        toast.error(t('请先在参考图库或设置中选择默认底图与动作姿势'))
        return
      }

      if (preset) {
        applyPresetCostume(preset)
      } else if (pendingSnap || options?.items !== undefined) {
        applySelection(
          items.map((i) => i.id),
          {
            outfitId: resolved.outfitId,
            outfitVersionId: resolved.outfitVersionId,
            recordHistory: false,
          },
        )
      }
      setConfirmTryOnOpen(false)
      setPendingTryOn(null)
      setSubmittingTryOn(true)
      try {
        const [portraitAssetId, poseAssetId] = await Promise.all([
          resolveReferenceAssetId(activePortraitRef, { queryClient }),
          resolveReferenceAssetId(activePoseRef, { queryClient }),
        ])

        const targetOutfitId = resolved.outfitId
        const targetOutfitVersionId = resolved.outfitVersionId
        const matchedOutfit = targetOutfitId
          ? (outfitsQueryRes.data ?? []).find((o) => o.id === targetOutfitId)
          : undefined
        const resolvedPrompt =
          options?.prompt?.trim() ||
          (preset
            ? buildTryOnPromptClient([], {
                scene: preset.category,
                scenePreset: selectedScenePreset,
                userProfile: settings.userProfile,
                outfitPrompt: preset.prompt || preset.title,
                poseMode: selectedPoseMode,
              })
            : buildTryOnPromptClient(items, {
                scene: matchedOutfit?.scene,
                scenePreset: selectedScenePreset,
                userProfile: settings.userProfile,
                outfitPrompt: matchedOutfit?.aggregatedMeta?.outfitPrompt,
                poseMode: selectedPoseMode,
              }))
        const seedNumber =
          options?.seed ??
          (Number.isSafeInteger(Number(studioRun.seed)) && Number(studioRun.seed) > 0
            ? Number(studioRun.seed)
            : Math.floor(100000 + Math.random() * 899999))

        const basePayload = {
          assetId: portraitAssetId,
          poseAssetId,
          poseMode: selectedPoseMode,
          quality: q,
          seed: seedNumber,
          prompt: resolvedPrompt,
        }

        let payload
        if (preset) {
          const presetAssetId = await resolveReferenceAssetId(
            {
              refKey: preset.refKey,
              imageUrl: preset.imageUrl,
              assetId: preset.assetId,
            },
            { queryClient },
          )
          payload = {
            ...basePayload,
            wardrobeAssetId: presetAssetId,
          }
        } else if (targetOutfitId && targetOutfitVersionId) {
          payload = {
            ...basePayload,
            outfitVersionId: targetOutfitVersionId,
            outfitId: targetOutfitId,
            bindToOutfit: true,
          }
        } else {
          // Export headless mannequin composite PNG and upload as independent wardrobe asset
          const compositeAsset = await exportAndUploadOutfitComposite(items, {
            mode: composeMode,
            boardTransforms,
          })
          payload = {
            ...basePayload,
            wardrobeAssetId: compositeAsset.id,
          }
        }

        const dispatchMode: RenderDispatchMode =
          options?.dispatchMode ?? settings.renderDispatchMode ?? 'background'
        const idempotencyKey = `atelier-${crypto.randomUUID()}`

        if (dispatchMode === 'foreground') {
          setStudioRun({
            status: 'running',
            progress: 14,
            stepText: '正在解析服装轮廓与材质垂感…',
            resultImageUrl: '',
            seed: String(seedNumber),
            sourceOutfitId: targetOutfitId,
            sourceOutfitVersionId: targetOutfitVersionId,
          })
          void navigate({ to: '/studio' })
        }

        const view = await createRenderTask(payload, idempotencyKey)
        void queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] })
        if (view) {
          knownActiveIdsRef.current.add(view.task.id)
          if (dispatchMode === 'foreground') {
            applyTaskViewToState(view)
          } else {
            toast.info(t('已加入后台渲染队列，完成后将提醒查看'), {
              action: {
                label: t('查看队列'),
                onClick: () => setTaskDrawerOpen(true),
              },
            })
          }
          await refreshRenderTasks()
          if (['pending', 'queued', 'running'].includes(view.task.status)) {
            ensureBackgroundPolling()
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : '发起试穿任务失败'
        if ((options?.dispatchMode ?? settings.renderDispatchMode ?? 'background') === 'foreground') {
          setStudioRun((prev) => ({
            ...prev,
            status: 'failed',
            progress: 0,
            stepText: '试穿发起失败',
            errorMessage: msg,
          }))
        }
        toast.error(msg)
      } finally {
        setSubmittingTryOn(false)
      }
    },
    [
      activeItems,
      activePresetCostume,
      activePoseRef,
      activePortraitRef,
      activeWardrobe,
      applyPresetCostume,
      applySelection,
      applyTaskViewToState,
      boardTransforms,
      composeMode,
      ensureBackgroundPolling,
      navigate,
      outfitsQueryRes.data,
      pendingTryOn,
      queryClient,
      refreshRenderTasks,
      remainingCredits,
      selectedPoseMode,
      selectedQuality,
      selectedScenePreset,
      settings.renderDispatchMode,
      settings.userProfile,
      sourceOutfitId,
      sourceOutfitVersionId,
      studioRun.seed,
    ],
  )

  const cancelRenderTaskById = useCallback(
    async (taskId: string) => {
      try {
        const view = await cancelRenderTask(taskId)
        knownActiveIdsRef.current.delete(taskId)
        if (view && studioRunRef.current.taskId === taskId) {
          applyTaskViewToState(view)
        }
        await refreshRenderTasks()
        void queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] })
        toast.success(t('已取消任务并退还算力'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('取消任务失败'))
      }
    },
    [applyTaskViewToState, queryClient, refreshRenderTasks],
  )

  const cancelActiveRender = useCallback(async () => {
    const taskId = studioRun.taskId
    if (!taskId) {
      setStudioRun((prev) => ({ ...prev, status: 'idle', progress: 0 }))
      return
    }
    await cancelRenderTaskById(taskId)
  }, [cancelRenderTaskById, studioRun.taskId])

  const updateAtelierSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      const updated = await updateAppSettings(patch)
      queryClient.setQueryData(appSettingsQuery.queryKey, updated)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'credits'] }),
      ])
    },
    [queryClient],
  )

  const activeImportCount = importSessions.filter(
    (s) => s.status === 'pending' || s.progress.running > 0,
  ).length
  const readyImportCount = importSessions.filter(
    (s) => s.status === 'analyzed' && s.progress.running === 0,
  ).length

  const activeRenderCount =
    renderTasks.filter((item) => ['pending', 'queued', 'running'].includes(item.task.status)).length +
    (avatarJob && (avatarJob.status === 'queued' || avatarJob.status === 'processing') ? 1 : 0) +
    activeImportCount

  const value: AtelierContextValue = {
    wardrobe,
    activeWardrobe,
    categories,
    outfitCount,
    presetOutfitCount,
    totalOutfitCount,
    settings,
    credits,
    remainingCredits,
    weeklyBudget,
    userReferences,
    favoriteRefKeys,
    portraitChoices,
    poseChoices,
    activePortraitRef,
    activePoseRef,
    overridePortraitRefKey,
    overridePoseRefKey,
    setOverridePortraitRefKey,
    setOverridePoseRefKey,
    selectedQuality,
    setSelectedQuality,
    selectedScenePreset,
    setSelectedScenePreset,
    selectedPoseMode,
    setSelectedPoseMode,
    outfits: outfitsQueryRes.data ?? [],
    selectedIds,
    activeItems,
    lockedIds,
    composeMode,
    setComposeMode,
    boardTransforms,
    setBoardTransforms,
    canUndo: histIdx > 0,
    undoCompose,
    toggleLock,
    toggleItemInOutfit,
    applySelection,
    sourceOutfitId,
    sourceOutfitVersionId,
    activePresetCostume,
    applyPresetCostume,
    clearPresetCostume,
    confirmTryOnOpen,
    setConfirmTryOnOpen: handleSetConfirmTryOnOpen,
    tweakTryOnInStudio,
    pendingTryOn,
    requestTryOn,
    studioRun,
    setStudioRun,
    submittingTryOn,
    renderTasks,
    activeRenderCount,
    unreadCompletedCount,
    clearUnreadCompleted,
    taskDrawerOpen,
    setTaskDrawerOpen,
    openTaskPreview,
    loadTaskById,
    cancelRenderTaskById,
    refreshRenderTasks,
    importSessions,
    activeImportCount,
    readyImportCount,
    reviewImportSessionId,
    foregroundImportSessionId,
    openImportReview,
    closeImportReview,
    refreshImportSessions,
    startImportSessionJob,
    moveForegroundImportToBackground,
    dismissImportSession,
    avatarJob,
    startAvatarGenerationJob,
    startAiTryOn,
    cancelActiveRender,
    resumeLatestRenderTask,
    updateAtelierSettings,
  }

  return <AtelierContext.Provider value={value}>{children}</AtelierContext.Provider>
}

export function useAtelier() {
  const ctx = useContext(AtelierContext)
  if (!ctx) throw new Error('useAtelier must be used inside AtelierProvider')
  return ctx
}
