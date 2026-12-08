import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import {
  commitWardrobeImport,
  getWardrobeImportSession,
  importQueryKeys,
  startImportStandardize,
} from '@/api/wardrobe'
import { Icon } from '@/components/atelier/Icons'
import { ZoomViewport } from '@/components/common/ZoomViewport'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { t } from '@/i18n'
import { normalizeCategoryToZh } from '@/lib/composeRules'
import type {
  GarmentAttributes,
  GarmentFit,
  GarmentLength,
  GarmentThickness,
  GarmentWeatherFlag,
} from '@/lib/garmentMeta'
import { useAtelier } from '@/store/atelierStore'
import type { SmartImportDraft, SmartImportSessionView, StandardizeStatus, WardrobeSeason } from '@/types/wardrobe'

type PreviewMode = 'white' | 'cutout' | 'originalCutout' | 'original'

interface DraftRow {
  id: string
  assetId: string
  originalImageUrl: string
  originalCutoutImageUrl?: string | null
  cutoutAssetId?: string | null
  cutoutImageUrl?: string | null
  standardizedCutoutImageUrl?: string | null
  standardizedAssetId?: string | null
  standardizedImageUrl?: string | null
  standardizeStatus: StandardizeStatus
  standardizeError?: string | null
  imageUrl: string
  previewMode: PreviewMode
  name: string
  category: string
  season: WardrobeSeason
  colorHex: string
  colorName: string
  size: string
  material: string
  tags: string[]
  attributes: GarmentAttributes
  confidence: number
  selected: boolean
  duplicate: boolean
}

const WEATHER_FLAG_OPTIONS: GarmentWeatherFlag[] = ['防风', '防水', '透气', '怕雨']
const FORMALITY_LEVELS = [1, 2, 3, 4, 5] as const

function defaultPreviewMode(draft: {
  standardizedImageUrl?: string | null
  originalCutoutImageUrl?: string | null
  cutoutImageUrl?: string | null
}): PreviewMode {
  if (draft.standardizedImageUrl) return 'white'
  if (draft.originalCutoutImageUrl) return 'originalCutout'
  if (draft.cutoutImageUrl) return 'cutout'
  return 'original'
}

function mergeRemoteDrafts(prev: DraftRow[], remoteDrafts: SmartImportDraft[]): DraftRow[] {
  const prevMap = new Map(prev.map((row) => [row.id, row]))
  return remoteDrafts.map((remote) => {
    const local = prevMap.get(remote.id)
    const stdUrl = remote.standardizedImageUrl ?? local?.standardizedImageUrl ?? null
    const cutUrl = remote.cutoutImageUrl ?? local?.cutoutImageUrl ?? (remote.cutoutAssetId ? remote.imageUrl : null)
    const faithUrl =
      remote.originalCutoutImageUrl ??
      local?.originalCutoutImageUrl ??
      (remote.originalCutoutAssetId
        ? `/api/assets/${encodeURIComponent(remote.originalCutoutAssetId)}/content`
        : null)
    const origUrl = remote.originalImageUrl ?? local?.originalImageUrl ?? `/api/assets/${encodeURIComponent(remote.assetId)}/content`
    const justGotStd = Boolean(!local?.standardizedImageUrl && stdUrl)
    return {
      id: remote.id,
      assetId: remote.assetId,
      originalImageUrl: origUrl,
      originalCutoutImageUrl: faithUrl,
      cutoutAssetId: remote.cutoutAssetId ?? local?.cutoutAssetId ?? null,
      cutoutImageUrl: cutUrl,
      standardizedCutoutImageUrl: remote.standardizedCutoutImageUrl ?? local?.standardizedCutoutImageUrl ?? null,
      standardizedAssetId: remote.standardizedAssetId ?? local?.standardizedAssetId ?? null,
      standardizedImageUrl: stdUrl,
      standardizeStatus: remote.standardizeStatus ?? local?.standardizeStatus ?? 'idle',
      standardizeError: remote.standardizeError ?? null,
      imageUrl: remote.imageUrl,
      previewMode: justGotStd
        ? 'white'
        : local?.previewMode ??
          defaultPreviewMode({ standardizedImageUrl: stdUrl, originalCutoutImageUrl: faithUrl, cutoutImageUrl: cutUrl }),
      name: local?.name ?? remote.name,
      category: local?.category ?? normalizeCategoryToZh(remote.category),
      season: local?.season ?? (remote.season || '四季'),
      colorHex: local?.colorHex ?? remote.colorHex ?? '#DDD5C7',
      colorName: local?.colorName ?? remote.colorName ?? '自然中性',
      size: local?.size ?? remote.size ?? '',
      material: local?.material ?? remote.material ?? '',
      tags: local?.tags ?? remote.tags ?? [],
      attributes: local?.attributes ?? remote.attributes ?? {},
      confidence: remote.confidence,
      selected: local?.selected ?? true,
      duplicate: Boolean(remote.duplicate),
    }
  })
}

function modeLabel(mode?: string): string {
  if (mode === 'vlm') return t('VLM 视觉大模型')
  if (mode === 'florence2') return t('Florence2 视觉解析')
  return t('本地色彩与轮廓识别')
}

export function ImportReviewModal() {
  const queryClient = useQueryClient()
  const {
    reviewImportSessionId,
    closeImportReview,
    dismissImportSession,
    refreshImportSessions,
    categories,
  } = useAtelier()

  const [session, setSession] = useState<SmartImportSessionView | null>(null)
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [tagInput, setTagInput] = useState('')
  const [zoomOpen, setZoomOpen] = useState(false)
  const loadedSessionIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!reviewImportSessionId) {
      setSession(null)
      setDrafts([])
      setActiveDraftId(null)
      setZoomOpen(false)
      loadedSessionIdRef.current = null
      return
    }

    let cancelled = false
    let timer: number | null = null
    const isFreshSession = loadedSessionIdRef.current !== reviewImportSessionId
    if (isFreshSession) {
      setDrafts([])
      setActiveDraftId(null)
      setLoading(true)
      loadedSessionIdRef.current = reviewImportSessionId
    }

    const fetchLatest = async () => {
      try {
        const latest = await getWardrobeImportSession(reviewImportSessionId)
        if (cancelled) return
        setSession(latest)
        setLoading(false)
        setDrafts((prev) => mergeRemoteDrafts(isFreshSession && prev.length === 0 ? [] : prev, latest.drafts))
        setActiveDraftId((curr) =>
          curr && latest.drafts.some((d) => d.id === curr) ? curr : (latest.drafts[0]?.id ?? null),
        )
        const stillWorking = latest.status === 'pending' || latest.progress.running > 0
        if (!stillWorking && timer !== null) {
          window.clearInterval(timer)
          timer = null
          void refreshImportSessions()
        }
      } catch (err) {
        if (cancelled) return
        setLoading(false)
        if (timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
        toast.error(err instanceof Error ? err.message : t('加载识别详情失败'))
      }
    }

    void fetchLatest()
    timer = window.setInterval(() => {
      void fetchLatest()
    }, 2200)

    return () => {
      cancelled = true
      if (timer !== null) window.clearInterval(timer)
    }
  }, [refreshImportSessions, reviewImportSessionId])

  const activeDraft = useMemo(
    () => drafts.find((d) => d.id === activeDraftId) ?? drafts[0] ?? null,
    [drafts, activeDraftId],
  )

  const updateDraft = (id: string, patch: Partial<DraftRow>) => {
    setDrafts((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  const updateDraftAttrs = (id: string, patch: Partial<GarmentAttributes>) => {
    setDrafts((prev) =>
      prev.map((row) =>
        row.id === id
          ? {
              ...row,
              attributes: {
                ...row.attributes,
                ...patch,
              },
            }
          : row,
      ),
    )
  }

  const activePreviewUrl = useMemo(() => {
    if (!activeDraft) return ''
    if (activeDraft.previewMode === 'white' && activeDraft.standardizedImageUrl) {
      return activeDraft.standardizedImageUrl
    }
    if (activeDraft.previewMode === 'cutout' && (activeDraft.cutoutImageUrl || activeDraft.imageUrl)) {
      return activeDraft.cutoutImageUrl || activeDraft.imageUrl
    }
    if (activeDraft.previewMode === 'originalCutout' && activeDraft.originalCutoutImageUrl) {
      return activeDraft.originalCutoutImageUrl
    }
    return activeDraft.originalImageUrl || activeDraft.imageUrl
  }, [activeDraft])

  const previewLabel = (mode: PreviewMode | undefined) => {
    if (mode === 'white') return t('AI 白底')
    if (mode === 'cutout') return t('AI 精抠')
    if (mode === 'originalCutout') return t('原图精抠')
    return t('原图')
  }

  const handleRestandardize = async (targetDraftIds?: string[]) => {
    if (!reviewImportSessionId) return
    try {
      const targetSet = targetDraftIds?.length ? new Set(targetDraftIds) : null
      const overrides = drafts
        .filter((d) => !targetSet || targetSet.has(d.id))
        .map((d) => ({
          id: d.id,
          ...(d.name.trim() ? { name: d.name.trim() } : {}),
          ...(d.category ? { category: d.category } : {}),
          ...(d.colorName ? { colorName: d.colorName } : {}),
          ...(d.material ? { material: d.material } : {}),
          ...(d.size ? { size: d.size } : {}),
          attributes: d.attributes,
        }))
      const updated = await startImportStandardize(reviewImportSessionId, targetDraftIds, overrides)
      setSession(updated)
      setDrafts((prev) => mergeRemoteDrafts(prev, updated.drafts))
      void refreshImportSessions()
      toast.info(t('已加入 AI 白底抠图优化队列'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('启动 AI 拆件优化失败'))
    }
  }

  const handleCommit = async () => {
    const chosen = drafts.filter((d) => d.selected)
    if (chosen.length === 0) return
    setCommitting(true)
    try {
      await commitWardrobeImport({
        sessionId: reviewImportSessionId ?? undefined,
        items: chosen.map((d) => ({
          name: d.name.trim() || t('未命名单品'),
          category: d.category || '其他',
          season: d.season,
          assetId: d.assetId,
          cutoutAssetId: d.cutoutAssetId ?? undefined,
          standardizedAssetId: d.standardizedAssetId ?? undefined,
          colorHex: d.colorHex,
          colorName: d.colorName,
          size: d.size.trim() || undefined,
          material: d.material.trim() || undefined,
          tags: d.tags,
          attributes: d.attributes,
        })),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'categories'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'health'] }),
        queryClient.invalidateQueries({ queryKey: ['assets'] }),
        queryClient.invalidateQueries({ queryKey: importQueryKeys.sessions }),
      ])
      toast.success(t('已成功入库 {n} 件单品', { n: chosen.length }))
      closeImportReview()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('批量入库失败'))
    } finally {
      setCommitting(false)
    }
  }

  const handleDiscard = async () => {
    if (!reviewImportSessionId) {
      closeImportReview()
      return
    }
    await dismissImportSession(reviewImportSessionId)
    toast.info(t('已放弃本批识别草稿'))
  }

  const categoryChoices = useMemo(() => {
    const list = [...categories]
    if (activeDraft && activeDraft.category && !list.includes(activeDraft.category)) {
      list.unshift(activeDraft.category)
    }
    if (!list.includes('其他')) list.push('其他')
    return list
  }, [categories, activeDraft])

  const selectedCount = drafts.filter((d) => d.selected).length
  const anyStandardizing = Boolean(session && (session.status === 'pending' || session.progress.running > 0))

  return (
    <>
      <Dialog
        open={Boolean(reviewImportSessionId)}
        onOpenChange={(open) => {
          if (!open) closeImportReview()
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="z-[130] flex max-h-[90dvh] w-[95vw] max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
        >
          {/* Header */}
          <DialogHeader className="shrink-0 flex-row items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3.5 sm:px-6">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="text-base font-semibold text-[var(--ink)]">
                  {t('衣物识别详情')}
                </DialogTitle>
                {session && (
                  <span className="rounded-full bg-[var(--bg-stone)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)]">
                    {modeLabel(session.mode)}
                  </span>
                )}
                {drafts.length > 0 && (
                  <span className="rounded-full bg-[var(--bg-stone)] px-2.5 py-0.5 text-[11px] text-[var(--ink-2)]">
                    {t('共识别 {n} 件', { n: drafts.length })}
                  </span>
                )}
              </div>
              {anyStandardizing && session ? (
                <p className="mt-1 flex items-center gap-1.5 text-xs text-[var(--ink-2)]">
                  <span className="inline-block size-2 animate-pulse rounded-full bg-amber-500" />
                  {session.stage === 'rembg'
                    ? t('正在进行前景透明抠图…')
                    : session.stage === 'recognizing'
                      ? t('正在识别单品分类、颜色与材质 Meta…')
                      : t('正在拆件生成纯白底标准图与精抠 ({done}/{total})…', {
                          done: session.progress.completed + session.progress.failed,
                          total: session.progress.total,
                        })}
                </p>
              ) : (
                <p className="mt-0.5 text-xs text-[var(--ink-3)]">
                  {t('可点击预览图放大检查抠图与白底效果，并核对完整单品档案后入库')}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {drafts.length > 0 && (
                <button
                  type="button"
                  className="chip-btn sm hidden sm:inline-flex"
                  disabled={anyStandardizing || committing}
                  onClick={() => void handleRestandardize(drafts.map((d) => d.id))}
                >
                  <Icon name="spark" size={12} />
                  {t('全部重新白底抠图')}
                </button>
              )}
              <button
                type="button"
                className="icon-circle-btn"
                onClick={closeImportReview}
                aria-label={t('关闭')}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </DialogHeader>

          {/* Body */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
            {loading && drafts.length === 0 ? (
              <div className="analyzing-box">
                <div className="spinner-ring lg" />
                <strong>{t('正在加载识别结果与单品档案…')}</strong>
                <p>{t('若后台正在进行白底精抠，可关闭弹窗稍后回来查看')}</p>
              </div>
            ) : drafts.length === 0 ? (
              <div className="analyzing-box">
                {session?.status === 'pending' ? (
                  <>
                    <div className="spinner-ring lg" />
                    <strong>
                      {session.stage === 'rembg'
                        ? t('正在分离前景与透明抠图…')
                        : t('正在分析图片中的服装单品…')}
                    </strong>
                    <p>{t('识别完成后将自动填充单品列表与 Meta 数据')}</p>
                  </>
                ) : (
                  <>
                    <strong>{t('该识别批次暂无草稿数据')}</strong>
                    <p>{session?.error || t('请关闭后重新拍照或选图录入')}</p>
                  </>
                )}
              </div>
            ) : (
              <>
                {/* Item Strip */}
                <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
                  {drafts.map((d, idx) => {
                    const thumb = d.standardizedImageUrl ?? d.cutoutImageUrl ?? d.imageUrl
                    const isActive = activeDraft?.id === d.id
                    const isBusy = d.standardizeStatus === 'queued' || d.standardizeStatus === 'processing'
                    return (
                      <div
                        key={d.id}
                        className={`import-strip-pill ${isActive ? 'is-active' : ''} ${!d.selected ? 'opacity-55' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={d.selected}
                          aria-label={t('选中 {name}', { name: d.name })}
                          onChange={() => updateDraft(d.id, { selected: !d.selected })}
                        />
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          onClick={() => setActiveDraftId(d.id)}
                        >
                          <div
                            className="h-11 w-9 shrink-0 overflow-hidden rounded-md border border-[var(--border)] bg-white p-0.5"
                            style={d.standardizedImageUrl ? { background: '#ffffff' } : undefined}
                          >
                            <img src={thumb} alt={d.name} className="h-full w-full object-contain" />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-[var(--ink)]">
                              {idx + 1}. {d.name || d.category}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--ink-3)]">
                              <span>{d.category}</span>
                              {d.standardizedImageUrl ? (
                                <span className="text-emerald-600 dark:text-emerald-400">· {t('已白底')}</span>
                              ) : isBusy ? (
                                <span className="text-amber-600 dark:text-amber-400">· {t('优化中')}</span>
                              ) : d.standardizeStatus === 'failed' ? (
                                <span className="text-rose-500">· {t('失败')}</span>
                              ) : null}
                            </div>
                          </div>
                        </button>
                      </div>
                    )
                  })}
                </div>

                {/* Main 2-Col Detail */}
                {activeDraft && (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-[290px_1fr]">
                    {/* Left: Image Preview + 3-Way Toggle + Zoom */}
                    <div className="flex flex-col gap-3">
                      <button
                        type="button"
                        onClick={() => setZoomOpen(true)}
                        className={`group relative aspect-[3/4] w-full overflow-hidden rounded-2xl border border-[var(--border)] transition hover:ring-2 hover:ring-[var(--ink)]/30 ${
                          activeDraft.previewMode === 'white' && activeDraft.standardizedImageUrl
                            ? 'bg-white'
                            : activeDraft.previewMode === 'cutout' ||
                                activeDraft.previewMode === 'originalCutout'
                              ? 'bg-checker-cutout'
                              : 'bg-[var(--bg-stone)]'
                        }`}
                        aria-label={t('点击放大查看图片')}
                      >
                        <img
                          src={activePreviewUrl}
                          alt={activeDraft.name}
                          className="h-full w-full object-contain p-2 transition duration-200 group-hover:scale-[1.02]"
                        />
                        {(activeDraft.standardizeStatus === 'queued' || activeDraft.standardizeStatus === 'processing') && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/35 text-xs text-white backdrop-blur-[1px]">
                            <div className="spinner-ring" />
                            <span>
                              {activeDraft.standardizeStatus === 'queued'
                                ? t('白底精抠排队中…')
                                : t('AI 白底拆件与精抠中…')}
                            </span>
                          </div>
                        )}
                        <span className="absolute right-2.5 bottom-2.5 rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-xs">
                          {t('点击放大')}
                        </span>
                      </button>

                      {/* 4-Way Switch */}
                      <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-stone)] p-1">
                        <button
                          type="button"
                          onClick={() => updateDraft(activeDraft.id, { previewMode: 'original' })}
                          className={`rounded-lg px-1 py-1.5 text-[11px] font-medium transition ${
                            activeDraft.previewMode === 'original'
                              ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)] shadow-xs'
                              : 'text-[var(--ink-2)]'
                          }`}
                        >
                          {t('原图')}
                        </button>
                        <button
                          type="button"
                          disabled={!activeDraft.originalCutoutImageUrl}
                          onClick={() => updateDraft(activeDraft.id, { previewMode: 'originalCutout' })}
                          className={`rounded-lg px-1 py-1.5 text-[11px] font-medium transition ${
                            activeDraft.previewMode === 'originalCutout'
                              ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)] shadow-xs'
                              : 'text-[var(--ink-2)] disabled:opacity-40'
                          }`}
                        >
                          {t('原图精抠')}
                        </button>
                        <button
                          type="button"
                          disabled={!activeDraft.standardizedImageUrl}
                          onClick={() => updateDraft(activeDraft.id, { previewMode: 'white' })}
                          className={`rounded-lg px-1 py-1.5 text-[11px] font-medium transition ${
                            activeDraft.previewMode === 'white'
                              ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)] shadow-xs'
                              : 'text-[var(--ink-2)] disabled:opacity-40'
                          }`}
                        >
                          {t('AI 白底')}
                        </button>
                        <button
                          type="button"
                          disabled={!activeDraft.cutoutImageUrl}
                          onClick={() => updateDraft(activeDraft.id, { previewMode: 'cutout' })}
                          className={`rounded-lg px-1 py-1.5 text-[11px] font-medium transition ${
                            activeDraft.previewMode === 'cutout'
                              ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)] shadow-xs'
                              : 'text-[var(--ink-2)] disabled:opacity-40'
                          }`}
                        >
                          {t('AI 精抠')}
                        </button>
                      </div>

                      <button
                        type="button"
                        className="chip-btn justify-center py-2 text-xs"
                        disabled={
                          committing ||
                          activeDraft.standardizeStatus === 'queued' ||
                          activeDraft.standardizeStatus === 'processing'
                        }
                        onClick={() => void handleRestandardize([activeDraft.id])}
                      >
                        <Icon name="spark" size={13} />
                        {activeDraft.standardizedImageUrl ? t('重新优化白底与精抠') : t('立即 AI 白底拆件与精抠')}
                      </button>
                      <p className="text-[11px] leading-relaxed text-[var(--ink-3)]">
                        {t('白底图由 AI 重绘生成，若款式或颜色与实物不符，可点上方按钮重新生成，或直接使用精抠原图入库')}
                      </p>
                      {activeDraft.standardizeStatus === 'failed' && activeDraft.standardizeError && (
                        <p className="rounded-lg bg-[var(--danger-soft)] px-2.5 py-1.5 text-xs text-[var(--danger)]">
                          {activeDraft.standardizeError}
                        </p>
                      )}
                    </div>

                    {/* Right: Complete Meta Fields */}
                    <div className="flex flex-col gap-3.5">
                      {/* Status & Confidence Badges */}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-app)] px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="rounded-full bg-[var(--bg-stone)] px-2 py-0.5 font-medium text-[var(--ink)]">
                            {t('置信度 {n}%', { n: activeDraft.confidence })}
                          </span>
                          {activeDraft.standardizedImageUrl && (
                            <span className="rounded-full bg-[var(--ok-soft)] px-2 py-0.5 text-[var(--ok)]">
                              {t('已生成白底标准图')}
                            </span>
                          )}
                          {activeDraft.cutoutAssetId && (
                            <span className="rounded-full bg-[var(--bg-stone)] px-2 py-0.5 text-[var(--ink-2)]">
                              {t('已透明精抠')}
                            </span>
                          )}
                          {activeDraft.duplicate && (
                            <span className="rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-[var(--danger)]">
                              {t('疑似重复单品')}
                            </span>
                          )}
                        </div>
                        <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--ink)]">
                          <input
                            type="checkbox"
                            checked={activeDraft.selected}
                            onChange={() => updateDraft(activeDraft.id, { selected: !activeDraft.selected })}
                          />
                          {t('纳入本次入库')}
                        </label>
                      </div>

                      {/* Name, Category, Season */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('单品名称')}</label>
                          <input
                            className="field-input w-full text-base sm:text-sm"
                            value={activeDraft.name}
                            onChange={(e) => updateDraft(activeDraft.id, { name: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('所属分类')}</label>
                          <select
                            className="field-select w-full text-base sm:text-sm"
                            value={activeDraft.category}
                            onChange={(e) => updateDraft(activeDraft.id, { category: e.target.value })}
                          >
                            {categoryChoices.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('适用季节')}</label>
                          <select
                            className="field-select w-full text-base sm:text-sm"
                            value={activeDraft.season}
                            onChange={(e) => updateDraft(activeDraft.id, { season: e.target.value as WardrobeSeason })}
                          >
                            {(['四季', '春秋', '夏季', '冬季'] as WardrobeSeason[]).map((s) => (
                              <option key={s} value={s}>
                                {t(s)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Color, Material, Size */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('主色调')}</label>
                          <div className="flex items-center gap-2">
                            <input
                              type="color"
                              value={activeDraft.colorHex || '#DDD5C7'}
                              onChange={(e) => updateDraft(activeDraft.id, { colorHex: e.target.value.toUpperCase() })}
                              className="h-9 w-10 shrink-0 cursor-pointer rounded-lg border border-[var(--border)] bg-transparent p-0.5"
                              aria-label={t('选择主色')}
                            />
                            <input
                              className="field-input w-full text-base sm:text-sm"
                              placeholder={t('颜色名称')}
                              value={activeDraft.colorName}
                              onChange={(e) => updateDraft(activeDraft.id, { colorName: e.target.value })}
                            />
                          </div>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('面料材质')}</label>
                          <input
                            className="field-input w-full text-base sm:text-sm"
                            placeholder={t('如：针织、牛仔、毛绒')}
                            value={activeDraft.material}
                            onChange={(e) => updateDraft(activeDraft.id, { material: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('尺码备注')}</label>
                          <input
                            className="field-input w-full text-base sm:text-sm"
                            placeholder={t('如：M / 38 / 均码')}
                            value={activeDraft.size}
                            onChange={(e) => updateDraft(activeDraft.id, { size: e.target.value })}
                          />
                        </div>
                      </div>

                      {/* Fit, Thickness, Length */}
                      <div className="grid grid-cols-3 gap-2.5">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('厚薄度')}</label>
                          <select
                            className="field-select w-full text-base sm:text-sm"
                            value={activeDraft.attributes.thickness ?? '适中'}
                            onChange={(e) =>
                              updateDraftAttrs(activeDraft.id, { thickness: e.target.value as GarmentThickness })
                            }
                          >
                            {(['轻薄', '适中', '加厚'] as GarmentThickness[]).map((th) => (
                              <option key={th} value={th}>
                                {th}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('袖长/衣长')}</label>
                          <select
                            className="field-select w-full text-base sm:text-sm"
                            value={activeDraft.attributes.sleeveOrLength ?? '常规'}
                            onChange={(e) =>
                              updateDraftAttrs(activeDraft.id, { sleeveOrLength: e.target.value as GarmentLength })
                            }
                          >
                            {(['无袖', '短款', '常规', '中长', '长款'] as GarmentLength[]).map((len) => (
                              <option key={len} value={len}>
                                {len}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('廓形版型')}</label>
                          <select
                            className="field-select w-full text-base sm:text-sm"
                            value={activeDraft.attributes.fit ?? '合身'}
                            onChange={(e) =>
                              updateDraftAttrs(activeDraft.id, { fit: e.target.value as GarmentFit })
                            }
                          >
                            {(['修身', '合身', '宽松'] as GarmentFit[]).map((fit) => (
                              <option key={fit} value={fit}>
                                {fit}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Temp Range & Formality */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">
                            {t('适穿温度区间 (°C)')}
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              className="field-input w-full text-base sm:text-sm"
                              value={activeDraft.attributes.tempMin ?? 12}
                              onChange={(e) =>
                                updateDraftAttrs(activeDraft.id, {
                                  tempMin: Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 12,
                                })
                              }
                            />
                            <span className="text-xs text-[var(--ink-3)]">~</span>
                            <input
                              type="number"
                              className="field-input w-full text-base sm:text-sm"
                              value={activeDraft.attributes.tempMax ?? 26}
                              onChange={(e) =>
                                updateDraftAttrs(activeDraft.id, {
                                  tempMax: Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : 26,
                                })
                              }
                            />
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">
                            {t('正式度 ({n}/5)', { n: activeDraft.attributes.formality ?? 3 })}
                          </label>
                          <div className="grid grid-cols-5 gap-1">
                            {FORMALITY_LEVELS.map((lvl) => {
                              const currentLvl = activeDraft.attributes.formality ?? 3
                              return (
                                <button
                                  key={lvl}
                                  type="button"
                                  onClick={() => updateDraftAttrs(activeDraft.id, { formality: lvl })}
                                  className={`rounded-lg border py-2 text-xs font-medium transition ${
                                    currentLvl === lvl
                                      ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--btn-ink-fg)]'
                                      : 'border-[var(--border)] bg-[var(--bg-app)] text-[var(--ink-2)]'
                                  }`}
                                >
                                  {lvl}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Weather Flags */}
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('天气与护理特性')}</label>
                        <div className="flex flex-wrap gap-1.5">
                          {WEATHER_FLAG_OPTIONS.map((flag) => {
                            const flags = activeDraft.attributes.weatherFlags ?? []
                            const active = flags.includes(flag)
                            return (
                              <button
                                key={flag}
                                type="button"
                                onClick={() =>
                                  updateDraftAttrs(activeDraft.id, {
                                    weatherFlags: active ? flags.filter((f) => f !== flag) : [...flags, flag],
                                  })
                                }
                                className={`chip-btn sm ${active ? 'is-active' : ''}`}
                              >
                                {flag}
                              </button>
                            )
                          })}
                        </div>
                      </div>

                      {/* Tags */}
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--ink-2)]">{t('风格与属性标签')}</label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {activeDraft.tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-stone)] px-2.5 py-1 text-xs text-[var(--ink-2)]"
                            >
                              {tag}
                              <button
                                type="button"
                                className="opacity-65 hover:opacity-100"
                                aria-label={t('移除标签 {tag}', { tag })}
                                onClick={() =>
                                  updateDraft(activeDraft.id, {
                                    tags: activeDraft.tags.filter((x) => x !== tag),
                                  })
                                }
                              >
                                ×
                              </button>
                            </span>
                          ))}
                          <div className="flex items-center gap-1">
                            <input
                              className="field-input h-7 w-28 px-2 text-base sm:text-xs"
                              placeholder={t('新增标签…')}
                              value={tagInput}
                              onChange={(e) => setTagInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && tagInput.trim()) {
                                  e.preventDefault()
                                  const nextTag = tagInput.trim()
                                  if (!activeDraft.tags.includes(nextTag)) {
                                    updateDraft(activeDraft.id, { tags: [...activeDraft.tags, nextTag] })
                                  }
                                  setTagInput('')
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="chip-btn sm"
                              onClick={() => {
                                const nextTag = tagInput.trim()
                                if (nextTag && !activeDraft.tags.includes(nextTag)) {
                                  updateDraft(activeDraft.id, { tags: [...activeDraft.tags, nextTag] })
                                  setTagInput('')
                                }
                              }}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* AI Prompt & Meta Summary */}
                      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-app)] p-3 text-xs">
                        <div className="mb-1.5 font-medium text-[var(--ink-2)]">{t('AI 语义与生成描述')}</div>
                        <div className="grid gap-1.5">
                          <div>
                            <span className="text-[11px] text-[var(--ink-3)]">{t('中文特征词：')}</span>
                            <input
                              className="field-input mt-0.5 w-full text-base sm:text-xs"
                              value={activeDraft.attributes.zhPrompt ?? ''}
                              placeholder={t('用于白底标准化与试穿提示词')}
                              onChange={(e) => updateDraftAttrs(activeDraft.id, { zhPrompt: e.target.value })}
                            />
                          </div>
                          {activeDraft.attributes.enPrompt && (
                            <p className="text-[11px] leading-relaxed text-[var(--ink-3)]">
                              EN Caption: <code className="text-[var(--ink-2)]">{activeDraft.attributes.enPrompt}</code>
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={committing}
                onClick={() => void handleDiscard()}
              >
                {t('放弃本批')}
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={committing}
                onClick={closeImportReview}
              >
                {t('稍后处理')}
              </button>
            </div>
            <button
              type="button"
              className="btn-obsidian"
              disabled={committing || selectedCount === 0 || drafts.length === 0}
              onClick={() => void handleCommit()}
            >
              {committing ? t('正在入库…') : t('确认入库 ({n} 件)', { n: selectedCount })}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Fullscreen Zoom Lightbox */}
      <Dialog open={zoomOpen && Boolean(activeDraft)} onOpenChange={setZoomOpen}>
        <DialogContent className="z-[140] flex h-[88dvh] w-[95vw] max-w-4xl flex-col gap-3 p-4 sm:max-w-4xl">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex flex-wrap items-center gap-2 text-sm">
              <span>{activeDraft?.name || t('图片放大预览')}</span>
              <span className="rounded-full bg-[var(--bg-stone)] px-2 py-0.5 text-[11px] font-normal text-[var(--ink-2)]">
                {previewLabel(activeDraft?.previewMode)}
              </span>
            </DialogTitle>
          </DialogHeader>
          {activeDraft && (
            <div
              className={`min-h-0 flex-1 overflow-hidden rounded-xl border border-[var(--border)] p-2 ${
                activeDraft.previewMode === 'white' && activeDraft.standardizedImageUrl
                  ? 'bg-white'
                  : activeDraft.previewMode === 'cutout' || activeDraft.previewMode === 'originalCutout'
                    ? 'bg-checker-cutout'
                    : 'bg-[var(--bg-stone)]'
              }`}
            >
              <ZoomViewport
                imageUrl={activePreviewUrl}
                alt={activeDraft.name}
                resetKey={`${activeDraft.id}-${activeDraft.previewMode}`}
                className="h-full min-h-0"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
