import { useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { uploadAsset } from '@/api/wardrobe'
import { CameraCaptureModal } from '@/components/atelier/CameraCaptureModal'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { canUseLiveCamera, MAX_RAW_UPLOAD_BYTES } from '@/lib/imageUpload'
import { useAtelier } from '@/store/atelierStore'

export function SmartImportSheet({
  open,
  categories: _categories,
  defaultCategory: _defaultCategory,
  onClose,
}: {
  open: boolean
  categories: string[]
  defaultCategory?: string
  onClose: () => void
}) {
  const {
    importSessions,
    activeImportCount,
    readyImportCount,
    foregroundImportSessionId,
    startImportSessionJob,
    moveForegroundImportToBackground,
    openImportReview,
    setTaskDrawerOpen,
  } = useAtelier()

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const cameraInputRef = useRef<HTMLInputElement | null>(null)
  const [cameraModalOpen, setCameraModalOpen] = useState(false)
  const [dispatchMode, setDispatchMode] = useState<'foreground' | 'background'>('foreground')
  const [autoStandardize, setAutoStandardize] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null)
  const [quickFile, setQuickFile] = useState<File | null>(null)

  const liveForegroundSession = useMemo(
    () =>
      foregroundImportSessionId
        ? importSessions.find((s) => s.sessionId === foregroundImportSessionId) ?? null
        : null,
    [foregroundImportSessionId, importSessions],
  )

  const latestReadySession = useMemo(
    () => importSessions.find((s) => s.status === 'analyzed' && s.progress.running === 0) ?? null,
    [importSessions],
  )

  if (!open) return null

  const isForegroundBusy = uploading || Boolean(liveForegroundSession)

  const handleFilesSelected = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return
    const selectedFiles = Array.from(files).slice(0, 20)
    const oversized = selectedFiles.find((f) => f.size > MAX_RAW_UPLOAD_BYTES)
    if (oversized) {
      toast.error(t('图片「{name}」体积过大（超过 50MB）', { name: oversized.name }))
      return
    }

    setUploading(true)
    setUploadProgress({ done: 0, total: selectedFiles.length })
    try {
      const assetIds: string[] = []
      for (let i = 0; i < selectedFiles.length; i += 1) {
        const file = selectedFiles[i]!
        const asset = await uploadAsset(file, {
          kind: 'wardrobe',
          source: 'import',
          filename: file.name,
        })
        assetIds.push(asset.id)
        setUploadProgress({ done: i + 1, total: selectedFiles.length })
      }

      setUploading(false)
      setUploadProgress(null)
      await startImportSessionJob(assetIds, {
        mode: dispatchMode,
        autoStandardize,
      })

      if (dispatchMode === 'background') {
        setQuickFile(null)
      }
    } catch (error) {
      setUploading(false)
      setUploadProgress(null)
      toast.error(error instanceof Error ? error.message : t('上传或提交智能录入任务失败'))
    }
  }

  const handleMoveToBackground = () => {
    moveForegroundImportToBackground(liveForegroundSession?.sessionId)
    onClose()
  }

  const resetAndClose = () => {
    if (uploading) return
    if (liveForegroundSession) {
      moveForegroundImportToBackground(liveForegroundSession.sessionId)
    }
    setQuickFile(null)
    onClose()
  }

  const fgStage = liveForegroundSession?.stage ?? 'queued'
  const fgProgress = liveForegroundSession?.progress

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

        {!isForegroundBusy ? (
          <div className="import-pick-grid">
            {/* Queue Status Banner if other jobs are running or waiting review */}
            {(activeImportCount > 0 || readyImportCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-stone)]/70 px-3 py-2 text-xs">
                <span className="text-[var(--ink-2)]">
                  {activeImportCount > 0 && readyImportCount > 0
                    ? t('后台录入中 {active} 批 · 待确认 {ready} 批', { active: activeImportCount, ready: readyImportCount })
                    : activeImportCount > 0
                      ? t('后台有 {active} 批衣物正在识别与白底精抠中', { active: activeImportCount })
                      : t('有 {ready} 批识别结果待展开确认入库', { ready: readyImportCount })}
                </span>
                <div className="flex items-center gap-1.5">
                  {latestReadySession && (
                    <button
                      type="button"
                      className="chip-btn sm is-active"
                      onClick={() => {
                        onClose()
                        openImportReview(latestReadySession.sessionId)
                      }}
                    >
                      {t('查看就绪详情')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={() => {
                      onClose()
                      setTaskDrawerOpen(true)
                    }}
                  >
                    {t('任务队列')}
                  </button>
                </div>
              </div>
            )}

            {/* Mode & White-bg Option Card */}
            <div className="grid gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-app)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-xs font-medium text-[var(--ink)]">{t('处理方式')}</strong>
                  <p className="text-[11px] text-[var(--ink-3)]">
                    {dispatchMode === 'foreground'
                      ? t('前台等待完成，识别后自动展开详情弹窗')
                      : t('立即转入后台队列，可连续上传多批，完成后弹窗提醒')}
                  </p>
                </div>
                <div className="inline-flex rounded-lg bg-[var(--bg-stone)] p-0.5">
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      dispatchMode === 'foreground'
                        ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)]'
                        : 'text-[var(--ink-2)]'
                    }`}
                    onClick={() => setDispatchMode('foreground')}
                  >
                    {t('前台处理（默认）')}
                  </button>
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      dispatchMode === 'background'
                        ? 'bg-[var(--ink)] text-[var(--btn-ink-fg)]'
                        : 'text-[var(--ink-2)]'
                    }`}
                    onClick={() => setDispatchMode('background')}
                  >
                    {t('后台排队')}
                  </button>
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 border-t border-[var(--border)] pt-2 text-xs">
                <span className="text-[var(--ink-2)]">
                  {t('自动 AI 拆件、白底标准化与透明精抠（去除人台、人体与文字）')}
                </span>
                <input
                  type="checkbox"
                  checked={autoStandardize}
                  onChange={(e) => setAutoStandardize(e.target.checked)}
                />
              </label>
            </div>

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
        ) : (
          <div className="analyzing-box">
            <div className="spinner-ring lg" />
            <strong>
              {uploading
                ? t('正在上传图片 ({done}/{total})…', {
                    done: uploadProgress?.done ?? 0,
                    total: uploadProgress?.total ?? 1,
                  })
                : fgStage === 'rembg'
                  ? t('正在执行透明抠图预处理…')
                  : fgStage === 'recognizing'
                    ? t('正在识别单品品类、色彩、面料与 Meta 属性…')
                    : fgStage === 'standardizing'
                      ? t('正在 AI 拆件优化纯白底与精抠 ({done}/{total})…', {
                          done: (fgProgress?.completed ?? 0) + (fgProgress?.failed ?? 0),
                          total: fgProgress?.total ?? liveForegroundSession?.drafts.length ?? 1,
                        })
                      : t('已提交后端队列，正在准备处理…')}
            </strong>
            <p>
              {t('全流程在后台异步执行，完成后将自动弹出居中详情页；您也可以转入后台继续逛衣橱')}
            </p>
            {liveForegroundSession && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className="chip-btn is-active"
                  onClick={handleMoveToBackground}
                >
                  {t('转入后台继续（完成后提醒）')}
                </button>
                {liveForegroundSession.drafts.length > 0 && (
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => {
                      onClose()
                      openImportReview(liveForegroundSession.sessionId)
                    }}
                  >
                    {t('先看已识别列表')}
                  </button>
                )}
              </div>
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
      </div>
    </div>
  )
}
