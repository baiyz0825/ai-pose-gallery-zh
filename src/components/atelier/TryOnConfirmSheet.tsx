import { useEffect, useState } from 'react'
import { Icon } from '@/components/atelier/Icons'
import { OutfitCollage } from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import { TRYON_SCENE_PRESETS } from '@/lib/garmentMeta'
import { QUALITY_META, useAtelier } from '@/store/atelierStore'
import { referenceImageUrl } from '@/lib/recipeImages'
import type { RenderDispatchMode } from '@/types/atelier'
import type { RenderQualityTier } from '@/types/render'

export function TryOnConfirmSheet() {
  const {
    confirmTryOnOpen,
    setConfirmTryOnOpen,
    tweakTryOnInStudio,
    pendingTryOn,
    activeItems,
    activePresetCostume,
    settings,
    portraitChoices,
    poseChoices,
    activePortraitRef,
    activePoseRef,
    setOverridePortraitRefKey,
    setOverridePoseRefKey,
    selectedScenePreset,
    setSelectedScenePreset,
    selectedQuality,
    setSelectedQuality,
    remainingCredits,
    weeklyBudget,
    submittingTryOn,
    startAiTryOn,
  } = useAtelier()

  const defaultDispatch: RenderDispatchMode = settings.renderDispatchMode ?? 'background'
  const [dispatchMode, setDispatchMode] = useState<RenderDispatchMode>(defaultDispatch)

  useEffect(() => {
    if (confirmTryOnOpen) {
      setDispatchMode(settings.renderDispatchMode ?? 'background')
    }
  }, [confirmTryOnOpen, settings.renderDispatchMode])

  if (!confirmTryOnOpen) return null

  const items = pendingTryOn?.items ?? activeItems
  const preset = pendingTryOn?.presetCostume ?? (pendingTryOn ? null : activePresetCostume)

  return (
    <div className="sheet-backdrop" onClick={() => !submittingTryOn && setConfirmTryOnOpen(false)}>
      <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <div className="sheet-head">
          <div>
            <h3>{t('生成真人 AI 试穿成片')}</h3>
            <p>{t('当前为无头套装模拟组合；确认算力后才调用模型生成真人试穿图')}</p>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            disabled={submittingTryOn}
            onClick={() => setConfirmTryOnOpen(false)}
            aria-label={t('关闭')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="confirm-preview-row">
          <div className="confirm-mini-stage is-mannequin-bg">
            {preset ? (
              <img
                src={referenceImageUrl(preset.imageUrl)}
                alt={preset.title}
                className="h-full w-full object-contain"
              />
            ) : (
              <OutfitCollage items={items} mode="mannequin" compact />
            )}
          </div>
          <div className="confirm-meta">
            <strong>
              {preset
                ? t('系统预置套装 · {name}', { name: preset.title })
                : t('当前 {n} 件单品', { n: items.length })}
            </strong>
            <span>
              {preset
                ? preset.tags?.slice(0, 4).join(' · ') || t('整套参考图直接 AI 试穿')
                : items
                    .map((i) => i.currentVersion.name)
                    .slice(0, 4)
                    .join(' · ')}
            </span>
            <div className="confirm-chips">
              <span>
                {t('底图：{name}', { name: activePortraitRef?.title || t('未选择') })}
              </span>
              <span>
                {t('姿势：{name}', { name: activePoseRef?.title || t('未选择') })}
              </span>
            </div>
          </div>
        </div>

        <div className="mb-3 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--bg-stone)]/60 p-2.5 text-xs">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="shrink-0 text-[var(--ink-secondary)]">{t('换底图：')}</span>
            {portraitChoices.slice(0, 6).map((p) => (
              <button
                key={p.refKey}
                type="button"
                className={`chip-btn sm shrink-0 ${activePortraitRef?.refKey === p.refKey ? 'is-active' : ''}`}
                onClick={() => setOverridePortraitRefKey(p.refKey)}
              >
                {p.title.split('·')[1] || p.title}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="shrink-0 text-[var(--ink-secondary)]">{t('换姿势：')}</span>
            {poseChoices.slice(0, 6).map((p) => (
              <button
                key={p.refKey}
                type="button"
                className={`chip-btn sm shrink-0 ${activePoseRef?.refKey === p.refKey ? 'is-active' : ''}`}
                onClick={() => setOverridePoseRefKey(p.refKey)}
              >
                {p.title}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="shrink-0 text-[var(--ink-secondary)]">{t('场景光影：')}</span>
            {TRYON_SCENE_PRESETS.map((sc) => (
              <button
                key={sc.key}
                type="button"
                className={`chip-btn sm shrink-0 ${selectedScenePreset === sc.key ? 'is-active' : ''}`}
                onClick={() => setSelectedScenePreset(sc.key)}
              >
                {sc.label}
              </button>
            ))}
          </div>
        </div>

        <div className="tier-picker">
          {(['fast', 'standard', 'hd'] as RenderQualityTier[]).map((tier) => {
            const meta = QUALITY_META[tier]
            return (
              <button
                key={tier}
                type="button"
                className={`tier-option ${selectedQuality === tier ? 'is-active' : ''}`}
                onClick={() => setSelectedQuality(tier)}
              >
                <div className="tier-top">
                  <strong>{t(meta.label)}</strong>
                  <span>{t('{n} 点', { n: meta.cost })}</span>
                </div>
                <small>{t(meta.eta)}</small>
              </button>
            )
          })}
        </div>

        <div className="confirm-quota-line">
          <span>{t('运行方式')}</span>
          <div className="flex items-center gap-1.5">
            {(
              [
                { mode: 'background', label: t('后台排队') },
                { mode: 'foreground', label: t('前台查看') },
              ] as const
            ).map((opt) => (
              <button
                key={opt.mode}
                type="button"
                className={`chip-btn sm ${dispatchMode === opt.mode ? 'is-active' : ''}`}
                onClick={() => setDispatchMode(opt.mode)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="confirm-quota-line">
          <span>{t('本周剩余算力')}</span>
          <strong>
            {t('{rem} / {total} 点', { rem: remainingCredits, total: weeklyBudget })}
          </strong>
        </div>

        <div className="sheet-actions">
          <button
            type="button"
            className="btn-ghost"
            disabled={submittingTryOn}
            onClick={tweakTryOnInStudio}
          >
            {t('微调参数')}
          </button>
          <button
            type="button"
            className="btn-obsidian"
            disabled={submittingTryOn}
            onClick={() =>
              void startAiTryOn({
                quality: selectedQuality,
                dispatchMode,
                presetCostume: preset ?? undefined,
              })
            }
          >
            <Icon name="spark" size={15} />
            {submittingTryOn
              ? t('正在提交…')
              : dispatchMode === 'background'
                ? t('后台排队 · {n} 点', { n: QUALITY_META[selectedQuality].cost })
                : t('消耗 {n} 点生成', { n: QUALITY_META[selectedQuality].cost })}
          </button>
        </div>
      </div>
    </div>
  )
}
