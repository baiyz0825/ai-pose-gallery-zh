import { useNavigate } from '@tanstack/react-router'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { QUALITY_META, useAtelier } from '@/store/atelierStore'
import type { RenderQualityTier, RenderTaskView } from '@/types/render'
import type { SmartImportSessionView } from '@/types/wardrobe'

function formatTaskTime(iso?: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function getTaskQualityLabel(task: RenderTaskView): string {
  const snap = (task.task.snapshot ?? {}) as Record<string, unknown>
  const q = snap.quality
  if (q === 'fast' || q === 'standard' || q === 'hd') {
    return t(QUALITY_META[q as RenderQualityTier].label)
  }
  return t('标准画质')
}

function getTaskResultUrl(task: RenderTaskView): string | null {
  const res = task.results.find((r) => r.assetId)
  return res?.assetId ? `/api/assets/${encodeURIComponent(res.assetId)}/content` : null
}

function getImportStageText(session: SmartImportSessionView): string {
  const { stage, progress, drafts } = session
  if (stage === 'rembg') return t('前景透明抠图中…')
  if (stage === 'recognizing') return t('AI 识别单品与属性中…')
  if (stage === 'standardizing') {
    const total = progress.total || drafts.length || 1
    const done = progress.completed + progress.failed
    return t('AI 白底拆件与精抠中 ({done}/{total})…', { done, total })
  }
  return t('排队等待识别处理…')
}

export function RenderTaskDrawer() {
  const navigate = useNavigate()
  const {
    settings,
    renderTasks,
    activeRenderCount,
    unreadCompletedCount,
    clearUnreadCompleted,
    taskDrawerOpen,
    setTaskDrawerOpen,
    openTaskPreview,
    cancelRenderTaskById,
    avatarJob,
    importSessions,
    openImportReview,
    dismissImportSession,
  } = useAtelier()

  const activeTasks = renderTasks.filter((item) =>
    ['pending', 'queued', 'running'].includes(item.task.status),
  )
  const historyTasks = renderTasks
    .filter((item) => !['pending', 'queued', 'running'].includes(item.task.status))
    .slice(0, 12)
  const activeImports = importSessions.filter(
    (s) => s.status === 'pending' || s.progress.running > 0,
  )
  const readyImports = importSessions.filter(
    (s) => (s.status === 'analyzed' && s.progress.running === 0) || s.status === 'failed',
  )
  const readyReviewCount = readyImports.filter((s) => s.status === 'analyzed').length
  const totalReadyHint = Math.max(unreadCompletedCount, readyReviewCount)
  const avatarActive = avatarJob && (avatarJob.status === 'queued' || avatarJob.status === 'processing')

  return (
    <>
      {(activeRenderCount > 0 || totalReadyHint > 0) && !taskDrawerOpen && (
        <button
          type="button"
          className={`floating-queue-pill ${activeRenderCount === 0 && totalReadyHint > 0 ? 'is-ready' : ''}`}
          onClick={() => {
            clearUnreadCompleted()
            setTaskDrawerOpen(true)
          }}
        >
          {activeRenderCount > 0 ? (
            <>
              <span className="queue-pulse-dot" />
              <span>
                {t('后台任务处理中 {n} 项', { n: activeRenderCount })}
              </span>
            </>
          ) : (
            <>
              <Icon name="check" size={14} />
              <span>
                {t('{n} 项结果已就绪 · 点击查看', { n: totalReadyHint })}
              </span>
            </>
          )}
        </button>
      )}

      {taskDrawerOpen && (
        <div
          className="sheet-backdrop task-drawer-backdrop"
          onClick={() => setTaskDrawerOpen(false)}
        >
          <div
            className="task-drawer-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('渲染任务队列')}</h3>
                <p>
                  {settings.renderDispatchMode === 'foreground'
                    ? t('当前默认：前台实时查看（可在设置调整）')
                    : t('当前默认：后台排队渲染（完成后可点此查看成片）')}
                </p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setTaskDrawerOpen(false)}
                aria-label={t('关闭')}
              >
                <Icon name="x" size={16} />
              </button>
            </div>

            <div className="task-drawer-scroll">
              <div className="task-section-head">
                <strong>{t('进行中与排队')}</strong>
                <span>{activeTasks.length + activeImports.length + (avatarActive ? 1 : 0)}</span>
              </div>

              {!avatarActive && activeTasks.length === 0 && activeImports.length === 0 ? (
                <p className="task-empty-note">{t('暂无正在执行的后台任务')}</p>
              ) : (
                <div className="task-list-col">
                  {activeImports.map((imp) => (
                    <div key={imp.sessionId} className="task-item-card is-running">
                      <div className="task-thumb-box is-loading">
                        {imp.previewThumbUrl ? (
                          <img src={imp.previewThumbUrl} alt={t('衣物录入')} />
                        ) : (
                          <div className="spinner-ring" />
                        )}
                      </div>
                      <div className="task-item-info">
                        <strong>
                          {t('衣物智能录入 · {n} 张原图', { n: imp.sourceAssetIds?.length || 1 })}
                        </strong>
                        <small>{getImportStageText(imp)}</small>
                      </div>
                      <button
                        type="button"
                        className="chip-btn sm"
                        onClick={() => openImportReview(imp.sessionId)}
                      >
                        {t('查看')}
                      </button>
                    </div>
                  ))}
                  {avatarActive && (
                    <div className="task-item-card is-running">
                      <div className="task-thumb-box is-loading">
                        <div className="spinner-ring" />
                      </div>
                      <div className="task-item-info">
                        <strong>{t('专属 2:3 全身身材底图')}</strong>
                        <small>
                          {avatarJob?.status === 'queued'
                            ? t('后台排队中，等待前序任务…')
                            : t('正在生成专属全身身材底图…')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="chip-btn sm"
                        onClick={() => {
                          setTaskDrawerOpen(false)
                          void navigate({ to: '/settings' })
                        }}
                      >
                        {t('查看')}
                      </button>
                    </div>
                  )}

                  {activeTasks.map((task, idx) => {
                    const st = task.task.status
                    return (
                      <div key={task.task.id} className="task-item-card is-running">
                        <div className="task-thumb-box is-loading">
                          <div className="spinner-ring" />
                        </div>
                        <div className="task-item-info">
                          <strong>
                            {t('真人试穿 · {q}', { q: getTaskQualityLabel(task) })}
                          </strong>
                          <small>
                            {st === 'running'
                              ? t('ComfyUI 渲染中…')
                              : st === 'queued'
                                ? t('已提交执行管线…')
                                : t('排队中（第 {n} 位）', { n: idx + 1 })}
                          </small>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            className="chip-btn sm"
                            onClick={() => openTaskPreview(task)}
                          >
                            {t('进度')}
                          </button>
                          <button
                            type="button"
                            className="chip-btn sm"
                            onClick={() => void cancelRenderTaskById(task.task.id)}
                          >
                            {t('取消')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {readyImports.length > 0 && (
                <>
                  <div className="task-section-head mt-4">
                    <strong>{t('衣物识别待确认（点击展开详情）')}</strong>
                    <span>{readyImports.length}</span>
                  </div>
                  <div className="task-list-col">
                    {readyImports.map((imp) => {
                      const ok = imp.status === 'analyzed'
                      const stdDone = imp.drafts.filter((d) => Boolean(d.standardizedImageUrl)).length
                      return (
                        <div
                          key={imp.sessionId}
                          role={ok ? 'button' : undefined}
                          tabIndex={ok ? 0 : undefined}
                          className={`task-item-card ${ok ? 'is-clickable' : ''}`}
                          onClick={() => {
                            if (ok) openImportReview(imp.sessionId)
                          }}
                          onKeyDown={(e) => {
                            if (ok && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault()
                              openImportReview(imp.sessionId)
                            }
                          }}
                        >
                          <div className="task-thumb-box" style={stdDone > 0 ? { background: '#ffffff' } : undefined}>
                            {imp.previewThumbUrl ? (
                              <img src={imp.previewThumbUrl} alt={t('衣物识别结果')} />
                            ) : (
                              <Icon name="hanger" size={18} />
                            )}
                          </div>
                          <div className="task-item-info">
                            <strong>
                              {ok
                                ? t('识别出 {n} 件单品', { n: imp.drafts.length })
                                : t('衣物识别失败')}
                            </strong>
                            <small>
                              {ok
                                ? stdDone > 0
                                  ? t('已完成 {s} 件白底精抠 · {time}', { s: stdDone, time: formatTaskTime(imp.createdAt) })
                                  : t('待确认入库 · {time}', { time: formatTaskTime(imp.createdAt) })
                                : imp.error || t('识别异常')}
                            </small>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {ok && (
                              <button
                                type="button"
                                className="chip-btn sm is-active"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  openImportReview(imp.sessionId)
                                }}
                              >
                                {t('展开详情')}
                              </button>
                            )}
                            <button
                              type="button"
                              className="chip-btn sm"
                              aria-label={t('删除批次')}
                              onClick={(e) => {
                                e.stopPropagation()
                                void dismissImportSession(imp.sessionId)
                              }}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}

              <div className="task-section-head mt-4">
                <strong>{t('最近渲染记录（点击查看效果）')}</strong>
                <span>{historyTasks.length}</span>
              </div>

              {historyTasks.length === 0 ? (
                <p className="task-empty-note">{t('暂无历史渲染记录')}</p>
              ) : (
                <div className="task-list-col">
                  {historyTasks.map((task) => {
                    const st = task.task.status
                    const thumb = getTaskResultUrl(task)
                    const ok = st === 'succeeded' || st === 'completed'
                    return (
                      <div
                        key={task.task.id}
                        role={ok ? 'button' : undefined}
                        tabIndex={ok ? 0 : undefined}
                        className={`task-item-card ${ok ? 'is-clickable' : ''}`}
                        onClick={() => {
                          if (ok) openTaskPreview(task)
                        }}
                        onKeyDown={(e) => {
                          if (ok && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault()
                            openTaskPreview(task)
                          }
                        }}
                      >
                        <div className="task-thumb-box">
                          {thumb ? (
                            <img src={thumb} alt={t('试穿成片')} />
                          ) : (
                            <Icon name="image" size={18} />
                          )}
                        </div>
                        <div className="task-item-info">
                          <strong>
                            {t('真人试穿 · {q}', { q: getTaskQualityLabel(task) })}
                          </strong>
                          <small>
                            {ok
                              ? t('已完成 · {time}', { time: formatTaskTime(task.task.createdAt) })
                              : st === 'cancelled'
                                ? t('已取消')
                                : t('生成失败')}
                          </small>
                        </div>
                        {ok && (
                          <button
                            type="button"
                            className="chip-btn sm is-active"
                            onClick={(e) => {
                              e.stopPropagation()
                              openTaskPreview(task)
                            }}
                          >
                            {t('打开预览')}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
