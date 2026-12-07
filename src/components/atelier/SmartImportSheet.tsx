import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import {
  analyzeWardrobeImport,
  commitWardrobeImport,
  getWardrobeImportSession,
  startImportStandardize,
  uploadAsset,
} from '@/api/wardrobe'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { normalizeCategoryToZh } from '@/lib/composeRules'
import { canUseLiveCamera } from '@/lib/imageUpload'
import { CameraCaptureModal } from '@/components/atelier/CameraCaptureModal'
import type { GarmentAttributes, GarmentFit, GarmentLength, GarmentThickness } from '@/lib/garmentMeta'
import type { SmartImportDraft, StandardizeStatus, WardrobeSeason } from '@/types/wardrobe'

const MAX_RAW_SELECT_BYTES = 40 * 1024 * 1024

interface DraftRow {
  id: string
  assetId: string
  cutoutAssetId?: string | null
  standardizedAssetId?: string | null
  standardizedImageUrl?: string | null
  standardizeStatus?: StandardizeStatus
  standardizeError?: string | null
  imageUrl: string
  previewMode?: 'cutout' | 'white'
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
  selected: boolean
  duplicate?: boolean
}

function mergeRemoteDrafts(prev: DraftRow[], remoteDrafts: SmartImportDraft[]): DraftRow[] {
  const prevMap = new Map(prev.map((row) => [row.id, row]))
  return remoteDrafts.map((remote) => {
    const local = prevMap.get(remote.id)
    return {
      id: remote.id,
      assetId: remote.assetId,
      cutoutAssetId: remote.cutoutAssetId ?? local?.cutoutAssetId,
      standardizedAssetId: remote.standardizedAssetId ?? local?.standardizedAssetId ?? null,
      standardizedImageUrl: remote.standardizedImageUrl ?? local?.standardizedImageUrl ?? null,
      standardizeStatus: remote.standardizeStatus ?? local?.standardizeStatus ?? 'idle',
      standardizeError: remote.standardizeError ?? null,
      imageUrl: remote.imageUrl,
      previewMode: local?.previewMode ?? 'cutout',
      name: local?.name ?? remote.name,
      category: local?.category ?? normalizeCategoryToZh(remote.category),
      season: local?.season ?? (remote.season || '四季'),
      colorHex: remote.colorHex ?? local?.colorHex,
      colorName: remote.colorName ?? local?.colorName,
      size: local?.size ?? remote.size,
      material: local?.material ?? remote.material,
      tags: remote.tags ?? local?.tags,
      attributes: local?.attributes ?? remote.attributes,
      confidence: remote.confidence,
      selected: local?.selected ?? true,
      duplicate: remote.duplicate,
    }
  })
}

export function SmartImportSheet({
  open,
  categories,
  defaultCategory,
  onClose,
}: {
  open: boolean
  categories: string[]
  defaultCategory?: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const cameraInputRef = useRef<HTMLInputElement | null>(null)
  const pollTimerRef = useRef<number | null>(null)
  const [cameraModalOpen, setCameraModalOpen] = useState(false)
  const [stage, setStage] = useState<'pick' | 'analyzing' | 'review'>('pick')
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [analyzeMode, setAnalyzeMode] = useState<string>('fallback')
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const [committing, setCommitting] = useState(false)
  const [standardizing, setStandardizing] = useState(false)
  const [stdProgress, setStdProgress] = useState<{ total: number; completed: number; failed: number; running: number } | null>(null)
  const [statusHint, setStatusHint] = useState('')
  const [expandedMetaIds, setExpandedMetaIds] = useState<string[]>([])

  // Quick manual upload fallback state if user wants a single direct item
  const [quickFile, setQuickFile] = useState<File | null>(null)

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }

  useEffect(() => {
    return () => stopPolling()
  }, [])

  useEffect(() => {
    if (!open) stopPolling()
  }, [open])

  if (!open) return null

  const startSessionPolling = (sid: string) => {
    stopPolling()
    setStandardizing(true)
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const session = await getWardrobeImportSession(sid)
        setDrafts((prev) => mergeRemoteDrafts(prev, session.drafts))
        setStdProgress(session.progress)
        if (session.progress.running === 0) {
          stopPolling()
          setStandardizing(false)
          if (session.progress.failed > 0 && session.progress.completed === 0) {
            toast.error(t('AI 白底拆件优化失败，请检查 ComfyUI 连接后重试'))
          } else if (session.progress.completed > 0) {
            toast.success(t('已完成 {n} 件单品白底标准化与精抠', { n: session.progress.completed }))
          }
        }
      } catch {
        stopPolling()
        setStandardizing(false)
      }
    }, 2000)
  }

  const handleTriggerStandardize = async (targetDraftIds?: string[]) => {
    if (!sessionId) {
      toast.error(t('当前为离线兜底草稿，无法调用 AI 拆件优化'))
      return
    }
    try {
      const targetSet = targetDraftIds?.length ? new Set(targetDraftIds) : null
      const draftOverrides = drafts
        .filter((d) => !targetSet || targetSet.has(d.id))
        .map((d) => ({
          id: d.id,
          ...(d.name.trim() ? { name: d.name.trim() } : {}),
          ...(d.category ? { category: d.category } : {}),
          ...(d.colorName ? { colorName: d.colorName } : {}),
          ...(d.material ? { material: d.material } : {}),
          ...(d.size ? { size: d.size } : {}),
          ...(d.attributes ? { attributes: d.attributes } : {}),
        }))
      const session = await startImportStandardize(sessionId, targetDraftIds, draftOverrides)
      setDrafts((prev) => mergeRemoteDrafts(prev, session.drafts))
      setStdProgress(session.progress)
      if (session.progress.running > 0) {
        startSessionPolling(sessionId)
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('启动 AI 拆件优化失败'))
    }
  }

  const handleFilesSelected = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return
    const selectedFiles = Array.from(files).slice(0, 20)
    const oversized = selectedFiles.find((f) => f.size > MAX_RAW_SELECT_BYTES)
    if (oversized) {
      toast.error(t('图片「{name}」体积过大（超过 40MB）', { name: oversized.name }))
      return
    }

    stopPolling()
    setStandardizing(false)
    setStdProgress(null)
    setStage('analyzing')
    setStatusHint(t('正在上传图片至本地资产库…'))
    try {
      const uploaded = []
      for (const file of selectedFiles) {
        const asset = await uploadAsset(file, {
          kind: 'wardrobe',
          source: 'import',
          filename: file.name,
        })
        uploaded.push({ file, asset })
      }

      setStatusHint(t('正在拆分单品、透明抠图与颜色打标…'))
      try {
        const res = await analyzeWardrobeImport(uploaded.map((u) => u.asset.id))
        setSessionId(res.sessionId)
        setAnalyzeMode(res.mode)
        setDrafts(
          res.drafts.map((d) => ({
            id: d.id,
            assetId: d.assetId,
            cutoutAssetId: d.cutoutAssetId,
            standardizedAssetId: d.standardizedAssetId ?? null,
            standardizedImageUrl: d.standardizedImageUrl ?? null,
            standardizeStatus: d.standardizeStatus ?? 'idle',
            standardizeError: d.standardizeError ?? null,
            imageUrl: d.imageUrl,
            previewMode: 'cutout',
            name: d.name,
            category: normalizeCategoryToZh(d.category),
            season: d.season || '四季',
            colorHex: d.colorHex,
            colorName: d.colorName,
            material: d.material,
            tags: d.tags,
            confidence: d.confidence,
            selected: true,
            duplicate: d.duplicate,
          })),
        )
        setStage('review')
      } catch {
        // Graceful fallback if import/analyze endpoint isn't available yet:
        // keep uploaded real assetIds so user can review & commit directly!
        setSessionId(undefined)
        setAnalyzeMode('fallback')
        setDrafts(
          uploaded.map(({ file, asset }, idx) => ({
            id: `draft-${idx}-${asset.id}`,
            assetId: asset.id,
            imageUrl: asset.contentUrl,
            previewMode: 'cutout',
            standardizeStatus: 'idle',
            name: file.name.replace(/\.[^.]+$/, '') || t('新衣物 {n}', { n: idx + 1 }),
            category:
              defaultCategory && defaultCategory !== '全部' && defaultCategory !== '套装'
                ? defaultCategory
                : '上衣',
            season: '四季',
            confidence: 70,
            selected: true,
          })),
        )
        setStage('review')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('上传图片失败'))
      setStage('pick')
    }
  }

  const handleCommit = async () => {
    const chosen = drafts.filter((d) => d.selected)
    if (chosen.length === 0) return
    stopPolling()
    setStandardizing(false)
    setCommitting(true)
    try {
      await commitWardrobeImport({
        sessionId,
        items: chosen.map((d) => ({
          name: d.name.trim() || t('未命名单品'),
          category: d.category || '其他',
          season: d.season,
          assetId: d.assetId,
          cutoutAssetId: d.cutoutAssetId ?? undefined,
          standardizedAssetId: d.standardizedAssetId ?? undefined,
          colorHex: d.colorHex,
          colorName: d.colorName,
          size: d.size,
          material: d.material,
          tags: d.tags,
          attributes: d.attributes,
        })),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'categories'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'health'] }),
        queryClient.invalidateQueries({ queryKey: ['assets'] }),
      ])
      toast.success(t('已成功入库 {n} 件单品', { n: chosen.length }))
      setStage('pick')
      setDrafts([])
      setStdProgress(null)
      setQuickFile(null)
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('批量入库失败'))
    } finally {
      setCommitting(false)
    }
  }

  const resetAndClose = () => {
    if (stage === 'analyzing' || committing) return
    stopPolling()
    setStandardizing(false)
    setStage('pick')
    setDrafts([])
    setStdProgress(null)
    setQuickFile(null)
    onClose()
  }

  const unstandardizedIds = drafts
    .filter((d) => d.selected && d.standardizeStatus !== 'done' && d.standardizeStatus !== 'queued' && d.standardizeStatus !== 'processing')
    .map((d) => d.id)

  return (
    <div className="sheet-backdrop" onClick={resetAndClose}>
      <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <div className="sheet-head">
          <div>
            <h3>{t('智能录入衣橱')}</h3>
            <p>{t('自动检测多件单品、透明抠图、白底拆件美化与重复提醒')}</p>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            onClick={resetAndClose}
            aria-label={t('关闭')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          onChange={(e) => {
            const files = e.target.files
            if (files?.[0]) setQuickFile(files[0])
            void handleFilesSelected(files)
            e.target.value = ''
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={(e) => {
            const files = e.target.files
            if (files?.[0]) setQuickFile(files[0])
            void handleFilesSelected(files)
            e.target.value = ''
          }}
        />

        {stage === 'pick' && (
          <div className="import-pick-grid">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                className="import-drop-btn"
                onClick={() => {
                  if (canUseLiveCamera()) {
                    setCameraModalOpen(true)
                  } else {
                    cameraInputRef.current?.click()
                  }
                }}
              >
                <Icon name="camera" size={24} />
                <strong>{t('拍照录入')}</strong>
                <span>{t('调用手机相机现场拍摄单品或全身穿搭')}</span>
              </button>
              <button
                type="button"
                className="import-drop-btn"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  if (e.dataTransfer.files?.length) {
                    setQuickFile(e.dataTransfer.files[0]!)
                    void handleFilesSelected(e.dataTransfer.files)
                  }
                }}
              >
                <Icon name="upload" size={24} />
                <strong>{t('相册批量上传（自动压缩）')}</strong>
                <span>{t('支持手机图库 HEIC / PNG / JPG / WebP 与拖拽选图')}</span>
              </button>
            </div>
            {quickFile && (
              <p className="text-center text-xs text-muted-foreground">{quickFile.name}</p>
            )}
          </div>
        )}

        <CameraCaptureModal
          open={cameraModalOpen}
          facingMode="environment"
          title={t('拍摄衣物照片')}
          onClose={() => setCameraModalOpen(false)}
          onCapture={(file) => {
            setQuickFile(file)
            void handleFilesSelected([file])
          }}
        />

        {stage === 'analyzing' && (
          <div className="analyzing-box">
            <div className="spinner-ring" />
            <strong>{statusHint || t('正在拆分单品与透明抠图…')}</strong>
            <p>{t('同步提取颜色、面料、分类与相似度去重')}</p>
          </div>
        )}

        {stage === 'review' && (
          <>
            {sessionId && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-stone)]/60 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1 text-[var(--ink-2)]">
                  {standardizing && stdProgress ? (
                    <span>
                      {t('正在串行拆件并优化白底图 ({done}/{total})…', {
                        done: stdProgress.completed + stdProgress.failed,
                        total: stdProgress.total,
                      })}
                    </span>
                  ) : stdProgress && stdProgress.completed > 0 ? (
                    <span>
                      {t('已完成 {n} 件单品白底标准化与精抠', { n: stdProgress.completed })}
                    </span>
                  ) : (
                    <span>
                      {t('全身照或褶皱拍摄可逐件提取并生成去皱纯白底标准图')}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="chip-btn sm is-active"
                  disabled={standardizing || committing || unstandardizedIds.length === 0}
                  onClick={() => void handleTriggerStandardize(unstandardizedIds)}
                >
                  <Icon name="spark" size={12} />
                  {standardizing
                    ? t('AI 拆件美化中…')
                    : t('AI 拆件并优化白底图')}
                </button>
              </div>
            )}

            <div className="import-review-list">
              {drafts.map((d) => {
                const showWhite = d.previewMode === 'white' && Boolean(d.standardizedImageUrl)
                const thumbSrc = showWhite ? d.standardizedImageUrl! : d.imageUrl
                const isBusy = d.standardizeStatus === 'queued' || d.standardizeStatus === 'processing'
                return (
                  <div key={d.id} className="import-review-row">
                    <input
                      type="checkbox"
                      checked={d.selected}
                      onChange={() =>
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === d.id ? { ...x, selected: !x.selected } : x)),
                        )
                      }
                    />
                    <div
                      className="import-thumb relative"
                      style={showWhite ? { background: '#ffffff' } : undefined}
                    >
                      <img src={thumbSrc} alt={d.name} />
                      {d.standardizedImageUrl && (
                        <button
                          type="button"
                          className="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1 py-0.5 text-[9px] text-white"
                          onClick={() =>
                            setDrafts((prev) =>
                              prev.map((x) =>
                                x.id === d.id
                                  ? { ...x, previewMode: x.previewMode === 'white' ? 'cutout' : 'white' }
                                  : x,
                              ),
                            )
                          }
                        >
                          {showWhite ? t('白底') : t('精抠')}
                        </button>
                      )}
                    </div>
                    <div className="import-meta">
                      <input
                        className="field-input sm"
                        value={d.name}
                        onChange={(e) =>
                          setDrafts((prev) =>
                            prev.map((x) => (x.id === d.id ? { ...x, name: e.target.value } : x)),
                          )
                        }
                      />
                      <div className="import-badges">
                        <select
                          className="field-select compact"
                          style={{ height: 24, fontSize: 11, padding: '0 6px' }}
                          value={d.category}
                          onChange={(e) =>
                            setDrafts((prev) =>
                              prev.map((x) => (x.id === d.id ? { ...x, category: e.target.value } : x)),
                            )
                          }
                        >
                          {Array.from(new Set([...categories, d.category])).map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <select
                          className="field-select compact"
                          style={{ height: 24, fontSize: 11, padding: '0 6px' }}
                          value={d.season}
                          onChange={(e) =>
                            setDrafts((prev) =>
                              prev.map((x) =>
                                x.id === d.id ? { ...x, season: e.target.value as WardrobeSeason } : x,
                              ),
                            )
                          }
                        >
                          {(['春秋', '夏季', '冬季', '四季'] as WardrobeSeason[]).map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <span className={d.confidence < 80 ? 'is-warn' : 'is-ok'}>
                          {t('置信度 {n}%', { n: d.confidence })}
                        </span>
                        {d.duplicate && <span className="is-warn">{t('疑似重复')}</span>}
                        {analyzeMode === 'fallback' && <span>{t('待确认')}</span>}
                        {d.standardizeStatus === 'queued' && <span>{t('排队中')}</span>}
                        {d.standardizeStatus === 'processing' && <span>{t('AI 拆件美化中…')}</span>}
                        {d.standardizeStatus === 'done' && <span className="is-ok">{t('已优化白底')}</span>}
                        {d.standardizeStatus === 'failed' && (
                          <span className="is-warn" title={d.standardizeError ?? undefined}>
                            {t('优化失败')}
                          </span>
                        )}
                        {d.material && <span className="meta-tag-pill">{d.material}</span>}
                        {d.attributes?.fit && <span className="meta-tag-pill">{d.attributes.fit}</span>}
                        {d.attributes?.thickness && <span className="meta-tag-pill">{d.attributes.thickness}</span>}
                        {typeof d.attributes?.tempMin === 'number' && typeof d.attributes?.tempMax === 'number' && (
                          <span className="meta-tag-pill">
                            {d.attributes.tempMin}–{d.attributes.tempMax}°C
                          </span>
                        )}
                        <button
                          type="button"
                          className="chip-btn sm"
                          style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                          onClick={() =>
                            setExpandedMetaIds((prev) =>
                              prev.includes(d.id) ? prev.filter((id) => id !== d.id) : [...prev, d.id],
                            )
                          }
                        >
                          {expandedMetaIds.includes(d.id) ? t('收起细项') : t('细项')}
                        </button>
                        {sessionId && !isBusy && d.standardizeStatus !== 'done' && (
                          <button
                            type="button"
                            className="chip-btn sm"
                            style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                            disabled={committing}
                            onClick={() => void handleTriggerStandardize([d.id])}
                          >
                            {d.standardizeStatus === 'failed' ? t('重试') : t('优化白底')}
                          </button>
                        )}
                      </div>
                      {expandedMetaIds.includes(d.id) && (
                        <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg bg-[var(--bg-stone)]/60 p-2">
                          <input
                            className="field-input sm"
                            placeholder={t('材质（如：纯棉、羊毛）')}
                            value={d.material ?? ''}
                            onChange={(e) =>
                              setDrafts((prev) =>
                                prev.map((x) => (x.id === d.id ? { ...x, material: e.target.value } : x)),
                              )
                            }
                          />
                          <input
                            className="field-input sm"
                            placeholder={t('尺码（如：M / 42）')}
                            value={d.size ?? ''}
                            onChange={(e) =>
                              setDrafts((prev) =>
                                prev.map((x) => (x.id === d.id ? { ...x, size: e.target.value } : x)),
                              )
                            }
                          />
                          <select
                            className="field-select compact"
                            style={{ height: 28, fontSize: 12 }}
                            value={d.attributes?.thickness ?? '适中'}
                            onChange={(e) =>
                              setDrafts((prev) =>
                                prev.map((x) =>
                                  x.id === d.id
                                    ? {
                                        ...x,
                                        attributes: {
                                          ...(x.attributes ?? {}),
                                          thickness: e.target.value as GarmentThickness,
                                        },
                                      }
                                    : x,
                                ),
                              )
                            }
                          >
                            {(['轻薄', '适中', '加厚'] as GarmentThickness[]).map((th) => (
                              <option key={th} value={th}>
                                {th}
                              </option>
                            ))}
                          </select>
                          <select
                            className="field-select compact"
                            style={{ height: 28, fontSize: 12 }}
                            value={d.attributes?.sleeveOrLength ?? '常规'}
                            onChange={(e) =>
                              setDrafts((prev) =>
                                prev.map((x) =>
                                  x.id === d.id
                                    ? {
                                        ...x,
                                        attributes: {
                                          ...(x.attributes ?? {}),
                                          sleeveOrLength: e.target.value as GarmentLength,
                                        },
                                      }
                                    : x,
                                ),
                              )
                            }
                          >
                            {(['无袖', '短款', '常规', '中长', '长款'] as GarmentLength[]).map((len) => (
                              <option key={len} value={len}>
                                {len}
                              </option>
                            ))}
                          </select>
                          <select
                            className="field-select compact col-span-2"
                            style={{ height: 28, fontSize: 12 }}
                            value={d.attributes?.fit ?? '合身'}
                            onChange={(e) =>
                              setDrafts((prev) =>
                                prev.map((x) =>
                                  x.id === d.id
                                    ? {
                                        ...x,
                                        attributes: {
                                          ...(x.attributes ?? {}),
                                          fit: e.target.value as GarmentFit,
                                        },
                                      }
                                    : x,
                                ),
                              )
                            }
                          >
                            {(['修身', '合身', '宽松'] as GarmentFit[]).map((fit) => (
                              <option key={fit} value={fit}>
                                {t('版型：{fit}', { fit })}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn-ghost"
                disabled={committing || standardizing}
                onClick={() => {
                  stopPolling()
                  setStage('pick')
                }}
              >
                {t('重选')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                disabled={committing || standardizing || drafts.filter((d) => d.selected).length === 0}
                onClick={() => void handleCommit()}
              >
                {committing
                  ? t('正在入库…')
                  : t('批量入库 ({n} 件)', { n: drafts.filter((d) => d.selected).length })}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
