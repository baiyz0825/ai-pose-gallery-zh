import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/notifications'
import { createInspiration, upsertCalendarEntry } from '@/api/atelier'
import { Icon } from '@/components/atelier/Icons'
import { OutfitCollage } from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import { buildTryOnPromptClient, TRYON_SCENE_PRESETS } from '@/lib/garmentMeta'
import { referenceImageUrl } from '@/lib/recipeImages'
import { QUALITY_META, useAtelier } from '@/store/atelierStore'
import type { TryOnPoseMode } from '@/types/atelier'
import type { RenderQualityTier } from '@/types/render'

export const Route = createFileRoute('/studio')({
  staticData: { title: 'AI 试穿室' },
  validateSearch: (search: Record<string, unknown>): { taskId?: string } => ({
    taskId: typeof search.taskId === 'string' && search.taskId.trim() ? search.taskId.trim() : undefined,
  }),
  component: StudioPage,
})

function todayIsoDate(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function StudioPage() {
  const navigate = useNavigate()
  const { taskId: searchTaskId } = Route.useSearch()
  const queryClient = useQueryClient()
  const {
    activeItems,
    activePresetCostume,
    outfits,
    sourceOutfitId,
    settings,
    portraitChoices,
    poseChoices,
    activePortraitRef,
    activePoseRef,
    setOverridePortraitRefKey,
    setOverridePoseRefKey,
    selectedQuality,
    setSelectedQuality,
    selectedScenePreset,
    setSelectedScenePreset,
    selectedPoseMode,
    setSelectedPoseMode,
    remainingCredits,
    studioRun,
    setStudioRun,
    submittingTryOn,
    startAiTryOn,
    cancelActiveRender,
    resumeLatestRenderTask,
    loadTaskById,
    setTaskDrawerOpen,
    clearUnreadCompleted,
    activeRenderCount,
  } = useAtelier()

  const matchedOutfit = useMemo(
    () => (sourceOutfitId ? outfits.find((o) => o.id === sourceOutfitId) : undefined),
    [outfits, sourceOutfitId],
  )

  const defaultPrompt = useMemo(
    () =>
      activePresetCostume && activeItems.length === 0
        ? buildTryOnPromptClient([], {
            scene: activePresetCostume.category,
            scenePreset: selectedScenePreset,
            userProfile: settings.userProfile,
            outfitPrompt: activePresetCostume.prompt || activePresetCostume.title,
            poseMode: selectedPoseMode,
          })
        : buildTryOnPromptClient(activeItems, {
            scene: matchedOutfit?.scene,
            scenePreset: selectedScenePreset,
            userProfile: settings.userProfile,
            outfitPrompt: matchedOutfit?.aggregatedMeta?.outfitPrompt,
            poseMode: selectedPoseMode,
          }),
    [
      activeItems,
      activePresetCostume,
      matchedOutfit?.scene,
      matchedOutfit?.aggregatedMeta?.outfitPrompt,
      selectedScenePreset,
      selectedPoseMode,
      settings.userProfile,
    ],
  )
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [promptEdited, setPromptEdited] = useState(false)
  const [promptExtra, setPromptExtra] = useState(defaultPrompt)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [savingInsp, setSavingInsp] = useState(false)
  const [loggingCalendar, setLoggingCalendar] = useState(false)

  useEffect(() => {
    if (!promptEdited) {
      setPromptExtra(defaultPrompt)
    }
  }, [defaultPrompt, promptEdited])

  useEffect(() => {
    if (searchTaskId) {
      void loadTaskById(searchTaskId)
    } else if (studioRun.status === 'idle') {
      void resumeLatestRenderTask()
    }
  }, [loadTaskById, resumeLatestRenderTask, searchTaskId, studioRun.status])

  const handleSaveToInspiration = async () => {
    if (!studioRun.resultAssetId) {
      toast.error(t('未找到成片资产，无法收入画册'))
      return
    }
    setSavingInsp(true)
    try {
      const today = todayIsoDate()
      await createInspiration({
        title: `${activePresetCostume?.title || activeItems[0]?.currentVersion.name || t('AI 试穿成片')} · ${t('试穿成片')}`,
        assetId: studioRun.resultAssetId,
        resultId: studioRun.resultId,
        outfitId: studioRun.sourceOutfitId,
        outfitVersionId: studioRun.sourceOutfitVersionId,
        scene: '日常通勤',
        date: today.replace(/-/g, '.'),
        calendarDay: new Date().getDate(),
        itemIds: activeItems.map((i) => i.id),
        poseLabel: activePoseRef?.title || t('自然站姿'),
        portraitLabel: activePortraitRef?.title || t('默认底图'),
        quality: QUALITY_META[selectedQuality].label,
        seed: studioRun.seed,
        favorite: true,
      })
      await queryClient.invalidateQueries({ queryKey: ['atelier', 'inspirations'] })
      toast.success(t('真人试穿成片已收入灵感画册'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('存入成片画册失败'))
    } finally {
      setSavingInsp(false)
    }
  }

  const handleLogToday = async () => {
    setLoggingCalendar(true)
    try {
      await upsertCalendarEntry(todayIsoDate(), {
        name:
          activePresetCostume?.title ||
          activeItems.map((i) => i.currentVersion.name).slice(0, 2).join(' + ') ||
          t('AI 试穿成片'),
        itemIds: activeItems.map((i) => i.id),
        outfitId: studioRun.sourceOutfitId,
        tryOnAssetId: studioRun.resultAssetId,
        weather: '18°C 多云',
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['atelier', 'calendar'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
        queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] }),
      ])
      toast.success(t('已记录至今日穿搭日历'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('记入日历失败'))
    } finally {
      setLoggingCalendar(false)
    }
  }

  return (
    <section className="page-shell is-studio">
      <header className="app-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={() => void navigate({ to: '/compose' })}
            aria-label={t('返回搭配台')}
          >
            <Icon name="chevronLeft" size={20} />
          </button>
        </div>
        <div className="topbar-center">
          <h1 className="topbar-title">{t('AI 试穿室')}</h1>
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className="chip-btn sm"
            onClick={() => {
              clearUnreadCompleted()
              setTaskDrawerOpen(true)
            }}
          >
            <Icon name="clock" size={13} />
            {activeRenderCount > 0
              ? t('任务队列 ({n})', { n: activeRenderCount })
              : t('任务列表')}
          </button>
          <span className="quota-chip">{t('余 {n} 点', { n: remainingCredits })}</span>
        </div>
      </header>

      <div className="studio-layout">
        <div className="studio-stage-card is-mannequin-bg">
          {studioRun.status === 'running' ? (
            <div className="studio-running-view">
              <div className="spinner-ring lg" />
              <strong>{studioRun.progress}%</strong>
              <p>{t(studioRun.stepText)}</p>
              <span className="persist-note">
                {t('任务已托管至后台队列，离开页面或断线均不会中断成片')}
              </span>
              <button
                type="button"
                className="btn-ghost sm"
                onClick={() => void cancelActiveRender()}
              >
                {t('取消本次任务')}
              </button>
            </div>
          ) : studioRun.status === 'done' && studioRun.resultImageUrl && !compareOriginal ? (
            <div className="studio-result-wrap">
              <img
                src={studioRun.resultImageUrl}
                alt={t('AI 试穿成片')}
                className="studio-result-img"
              />
              <button
                type="button"
                className="compare-pill"
                onClick={() => setCompareOriginal(true)}
              >
                {t('对比无头原图')}
              </button>
            </div>
          ) : (
            <div className="studio-flatlay-wrap">
              {activePresetCostume && activeItems.length === 0 ? (
                <img
                  src={referenceImageUrl(activePresetCostume.imageUrl)}
                  alt={activePresetCostume.title}
                  className="studio-result-img"
                  style={{ objectFit: 'contain' }}
                />
              ) : activeItems.length === 0 ? (
                <div className="empty-catalog" style={{ height: '100%', alignContent: 'center' }}>
                  <Icon name="hanger" size={30} />
                  <strong>{t('尚未选择试穿衣物')}</strong>
                  <p>{t('请先在搭配台挑选单品，或前往衣橱录入衣物后再发起真人试穿')}</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      onClick={() => void navigate({ to: '/compose' })}
                    >
                      {t('前往搭配台')}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost sm"
                      onClick={() => void navigate({ to: '/wardrobe', search: { rail: '全部' } })}
                    >
                      <Icon name="plus" size={14} />
                      {t('前往衣橱录入')}
                    </button>
                  </div>
                </div>
              ) : (
                <OutfitCollage items={activeItems} mode="mannequin" />
              )}
              {studioRun.status === 'done' && studioRun.resultImageUrl && (
                <button
                  type="button"
                  className="compare-pill"
                  onClick={() => setCompareOriginal(false)}
                >
                  {t('返回真人成片')}
                </button>
              )}
              {studioRun.status === 'failed' && studioRun.errorMessage && (
                <div
                  className="stage-focus-pill"
                  style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                >
                  <span>{studioRun.errorMessage}</span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="studio-controls-card">
          {studioRun.status === 'done' ? (
            <>
              <div className="studio-done-head">
                <span className="eyebrow">READY · SEED {studioRun.seed}</span>
                <h3>{t('真人试穿成片已生成')}</h3>
                <p>
                  {activePresetCostume && activeItems.length === 0
                    ? activePresetCostume.title
                    : activeItems.map((i) => i.currentVersion.name).join(' + ')}
                </p>
              </div>
              <div className="studio-done-actions">
                <button
                  type="button"
                  className="btn-obsidian"
                  disabled={savingInsp}
                  onClick={() => void handleSaveToInspiration()}
                >
                  <Icon name="heart" size={15} />
                  {savingInsp ? t('正在保存…') : t('存入成片画册')}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={loggingCalendar}
                  onClick={() => void handleLogToday()}
                >
                  <Icon name="calendar" size={15} />
                  {loggingCalendar ? t('正在记录…') : t('记入今日穿搭日历')}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() =>
                    void startAiTryOn({
                      quality: selectedQuality,
                      prompt: promptExtra,
                      seed: Number(studioRun.seed) || undefined,
                      dispatchMode: 'foreground',
                    })
                  }
                >
                  <Icon name="rotate" size={15} />
                  {t('再试一次 ({n}点)', { n: QUALITY_META[selectedQuality].cost })}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="studio-section">
                <div className="setting-flex-between">
                  <label className="sheet-label">{t('试穿底图（可临时覆盖）')}</label>
                  <Link to="/portraits" className="text-xs underline" style={{ color: 'var(--accent)' }}>
                    {t('更多底图')}
                  </Link>
                </div>
                <div className="ref-thumb-row">
                  {portraitChoices.slice(0, 6).map((p) => (
                    <button
                      key={p.refKey}
                      type="button"
                      className={`ref-mini-card ${
                        activePortraitRef?.refKey === p.refKey ? 'is-active' : ''
                      }`}
                      onClick={() => setOverridePortraitRefKey(p.refKey)}
                    >
                      <img src={p.imageUrl} alt={p.title} />
                      <span>{p.title.split('·')[1] || p.title}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="studio-section">
                <div className="setting-flex-between">
                  <label className="sheet-label">{t('动作姿势')}</label>
                  <Link to="/poses" className="text-xs underline" style={{ color: 'var(--accent)' }}>
                    {t('更多姿势')}
                  </Link>
                </div>
                <div className="pill-scroll-row tight">
                  {poseChoices.slice(0, 10).map((p) => (
                    <button
                      key={p.refKey}
                      type="button"
                      className={`chip-btn sm ${
                        activePoseRef?.refKey === p.refKey ? 'is-active' : ''
                      }`}
                      onClick={() => setOverridePoseRefKey(p.refKey)}
                    >
                      {p.title}
                    </button>
                  ))}
                </div>
              </div>

              <div className="studio-section">
                <label className="sheet-label">{t('场景氛围与光影预设')}</label>
                <div className="pill-scroll-row tight">
                  {TRYON_SCENE_PRESETS.map((sc) => (
                    <button
                      key={sc.key}
                      type="button"
                      className={`chip-btn sm ${selectedScenePreset === sc.key ? 'is-active' : ''}`}
                      onClick={() => setSelectedScenePreset(sc.key)}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="studio-section">
                <label className="sheet-label">{t('画质与算力消耗')}</label>
                <div className="tier-picker">
                  {(['fast', 'standard', 'hd'] as RenderQualityTier[]).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      className={`tier-option ${selectedQuality === tier ? 'is-active' : ''}`}
                      onClick={() => setSelectedQuality(tier)}
                    >
                      <div className="tier-top">
                        <strong>{t(QUALITY_META[tier].label)}</strong>
                        <span>{t('{n} 点', { n: QUALITY_META[tier].cost })}</span>
                      </div>
                      <small>{t(QUALITY_META[tier].eta)}</small>
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="advanced-toggle"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <span>{t('高级参数（提示词与种子）')}</span>
                <Icon name="chevron" size={15} />
              </button>
              {showAdvanced && (
                <div className="advanced-box">
                  <div className="mb-1 flex items-center justify-between text-xs text-[var(--ink-secondary)]">
                    <span>{promptEdited ? t('已自定义试穿提示词') : t('已根据单品材质与身材档案自动生成')}</span>
                    {promptEdited && (
                      <button
                        type="button"
                        className="underline"
                        style={{ color: 'var(--accent)' }}
                        onClick={() => {
                          setPromptEdited(false)
                          setPromptExtra(defaultPrompt)
                        }}
                      >
                        {t('重置默认提示词')}
                      </button>
                    )}
                  </div>
                  <textarea
                    className="field-textarea"
                    rows={3}
                    value={promptExtra}
                    onChange={(e) => {
                      setPromptEdited(true)
                      setPromptExtra(e.target.value)
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-[var(--ink-secondary)]">{t('姿势控制模式：')}</span>
                    <div className="flex gap-1.5">
                      {(
                        [
                          { id: 'dwpose', label: t('DWPose 骨骼（不拉瘦身材）') },
                          { id: 'original', label: t('原始线稿图') },
                        ] as Array<{ id: TryOnPoseMode; label: string }>
                      ).map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          className={`chip-btn sm ${selectedPoseMode === pm.id ? 'is-active' : ''}`}
                          onClick={() => setSelectedPoseMode(pm.id)}
                        >
                          {pm.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    className="field-input"
                    value={studioRun.seed}
                    onChange={(e) =>
                      setStudioRun((s) => ({ ...s, seed: e.target.value }))
                    }
                    placeholder={t('随机种子 (Seed)')}
                  />
                </div>
              )}

              <button
                type="button"
                className="btn-obsidian is-full"
                disabled={studioRun.status === 'running' || submittingTryOn}
                onClick={() =>
                  void startAiTryOn({
                    quality: selectedQuality,
                    prompt: promptExtra,
                    seed: Number(studioRun.seed) || undefined,
                    dispatchMode: 'foreground',
                  })
                }
              >
                <Icon name="spark" size={16} />
                {submittingTryOn
                  ? t('正在提交试穿任务…')
                  : t('确认消耗 {n} 点 · 生成真人试穿图', {
                      n: QUALITY_META[selectedQuality].cost,
                    })}
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
