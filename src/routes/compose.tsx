import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { createOutfit, startOutfitSynthesize } from '@/api/outfits'
import { Icon } from '@/components/atelier/Icons'
import {
  type BoardTransform,
  type CollageMode,
  computeMannequinLayout,
  OutfitCollage,
} from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import {
  computeSmartShuffle,
  deriveOutfitMetadata,
  getWardrobeItemCategory,
  getWardrobeItemImage,
  OUTFIT_SCENES,
} from '@/lib/composeRules'
import { aggregateOutfitMetaClient } from '@/lib/garmentMeta'
import { exportAndUploadOutfitComposite } from '@/lib/outfitCanvasExport'
import { referenceImageUrl } from '@/lib/recipeImages'
import { useAtelier } from '@/store/atelierStore'
import type { OutfitScene } from '@/types/atelier'
import type { WardrobeItem } from '@/types/wardrobe'

export const Route = createFileRoute('/compose')({
  staticData: { title: '搭配台' },
  component: ComposeAtelierPage,
})

function ComposeAtelierPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const {
    activeWardrobe,
    categories,
    selectedIds,
    activeItems,
    lockedIds,
    composeMode,
    setComposeMode,
    boardTransforms,
    setBoardTransforms,
    canUndo,
    undoCompose,
    toggleLock,
    toggleItemInOutfit,
    applySelection,
    activePresetCostume,
    clearPresetCostume,
    requestTryOn,
  } = useAtelier()

  const [activeCat, setActiveCat] = useState<string>('外套')
  const [trayExpanded, setTrayExpanded] = useState(true)
  const [catsExpanded, setCatsExpanded] = useState(false)
  const [fullPickerOpen, setFullPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [activeGarmentId, setActiveGarmentId] = useState<string | null>(null)
  const [shuffling, setShuffling] = useState(false)
  const [saveSheetOpen, setSaveSheetOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveScene, setSaveScene] = useState<OutfitScene>('日常通勤')
  const [savingOutfit, setSavingOutfit] = useState(false)
  const [autoSynthesize, setAutoSynthesize] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)

  const dragStart = useRef<{
    px: number
    py: number
    ox: number
    oy: number
    rect: DOMRect
  } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)

  const currentCat = categories.includes(activeCat) ? activeCat : (categories[0] ?? '外套')

  const smartShuffle = () => {
    setShuffling(true)
    window.setTimeout(() => setShuffling(false), 380)
    const next = computeSmartShuffle(activeWardrobe, activeItems, lockedIds)
    if (next.length > 0) {
      applySelection(next)
    }
  }

  const rotateItem = (item: WardrobeItem) => {
    setComposeMode('board')
    setBoardTransforms((prev) => {
      const base = prev[item.id] ||
        computeMannequinLayout(activeItems)[item.id] || {
          x: 24,
          y: 24,
          scale: 36,
          rotate: 0,
          z: 5,
        }
      return {
        ...prev,
        [item.id]: { ...base, rotate: base.rotate >= 12 ? -10 : base.rotate + 6 },
      }
    })
  }

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    item: WardrobeItem,
    transform: BoardTransform,
  ) => {
    if (composeMode !== 'board' || !stageRef.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setActiveGarmentId(item.id)
    setDraggingId(item.id)
    dragStart.current = {
      px: e.clientX,
      py: e.clientY,
      ox: transform.x,
      oy: transform.y,
      rect: stageRef.current.getBoundingClientRect(),
    }
  }

  const handlePointerMove = (
    e: React.PointerEvent<HTMLDivElement>,
    item: WardrobeItem,
  ) => {
    if (draggingId !== item.id || !dragStart.current) return
    const { px, py, ox, oy, rect } = dragStart.current
    const dxPct = ((e.clientX - px) / Math.max(1, rect.width)) * 100
    const dyPct = ((e.clientY - py) / Math.max(1, rect.height)) * 100
    setBoardTransforms((prev) => {
      const cur = prev[item.id] || computeMannequinLayout(activeItems)[item.id]
      if (!cur) return prev
      return {
        ...prev,
        [item.id]: {
          ...cur,
          x: Math.max(-6, Math.min(78, ox + dxPct)),
          y: Math.max(-4, Math.min(76, oy + dyPct)),
        },
      }
    })
  }

  const activeCatGarments = useMemo(
    () => activeWardrobe.filter((g) => getWardrobeItemCategory(g) === currentCat),
    [activeWardrobe, currentCat],
  )

  const wornInActiveCat = activeItems.find((i) => getWardrobeItemCategory(i) === currentCat)
  const selectedStageItem = activeItems.find((i) => i.id === activeGarmentId) || null

  const cycleCategoryGarment = (item: WardrobeItem, dir: -1 | 1) => {
    const itemCat = getWardrobeItemCategory(item)
    const pool = activeWardrobe.filter((g) => getWardrobeItemCategory(g) === itemCat)
    if (pool.length <= 1) return
    const idx = pool.findIndex((g) => g.id === item.id)
    const nextItem = pool[(idx + dir + pool.length) % pool.length]
    if (!nextItem) return
    toggleItemInOutfit(nextItem)
    setActiveGarmentId(nextItem.id)
  }

  const handleHorizontalWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.currentTarget.scrollLeft += e.deltaY
    }
  }

  const pickerFilteredGarments = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase()
    return activeWardrobe.filter((g) => {
      if (q) {
        const cat = getWardrobeItemCategory(g)
        return (
          g.currentVersion.name.toLowerCase().includes(q) ||
          cat.toLowerCase().includes(q) ||
          (g.colorName || '').toLowerCase().includes(q) ||
          (g.material || '').toLowerCase().includes(q) ||
          g.currentVersion.tags.some((tag) => tag.toLowerCase().includes(q))
        )
      }
      return getWardrobeItemCategory(g) === currentCat
    })
  }, [activeWardrobe, currentCat, pickerQuery])

  const derivedMeta = useMemo(() => deriveOutfitMetadata(activeItems), [activeItems])
  const aggMeta = useMemo(() => aggregateOutfitMetaClient(activeItems), [activeItems])

  const handleSaveOutfit = async () => {
    if (activeItems.length === 0) {
      toast.info(t('请先选择至少一件单品'))
      return
    }
    setSavingOutfit(true)
    try {
      const composite = await exportAndUploadOutfitComposite(activeItems, {
        mode: composeMode,
        boardTransforms,
      })
      const name = saveName.trim() || `${saveScene} · ${activeItems[0]?.currentVersion.name || '套装'}`
      const created = await createOutfit({
        name,
        scene: saveScene,
        season: derivedMeta.season,
        tempRange: aggMeta.tempRange || derivedMeta.tempRange,
        styleTags: derivedMeta.styleTags,
        notes: `${activeItems.map((i) => i.currentVersion.name).slice(0, 3).join(' + ')}（无头人台原图，尚未试穿）`,
        canonicalAssetId: composite.id,
        members: activeItems.map((item) => ({
          slot: getWardrobeItemCategory(item),
          wardrobeItemVersionId: item.currentVersion.id,
        })),
      })
      await queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
      applySelection(
        activeItems.map((i) => i.id),
        { outfitId: created.id, outfitVersionId: created.currentVersion.id, recordHistory: false },
      )
      setSaveSheetOpen(false)
      if (autoSynthesize) {
        void startOutfitSynthesize(created.id)
          .then(() => queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] }))
          .catch(() => undefined)
        toast.success(t('已存入衣橱「{name}」，AI 立体合成已在后台排队', { name: created.name }))
      } else {
        toast.success(t('已存入衣橱套装「{name}」', { name: created.name }))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存套装失败'))
    } finally {
      setSavingOutfit(false)
    }
  }

  return (
    <section className="page-shell is-compose">
      <header className="app-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={undoCompose}
            disabled={!canUndo}
            title={t('撤销上一步')}
            aria-label={t('撤销')}
          >
            <Icon name="undo" size={18} />
          </button>
        </div>

        <div className="topbar-center">
          <span className="topbar-brand">ATELIER</span>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={() => {
              if (activePresetCostume) {
                toast.info(
                  t('当前为系统预置整套参考，可直接点击「试穿」；如需保存自组套装请先切回单品混搭'),
                )
                return
              }
              setSaveName('')
              setSaveSheetOpen(true)
            }}
            title={t('存为衣橱套装')}
            aria-label={t('保存套装')}
          >
            <Icon name="save" size={18} />
          </button>
          <button
            type="button"
            className="topbar-pill-btn"
            onClick={() => requestTryOn()}
          >
            <Icon name="spark" size={13} />
            {t('试穿')}
          </button>
        </div>
      </header>

      <div className="atelier-compose-grid">
        {/* Center Studio Ghost-Mannequin / Free-Board Canvas */}
        <div className="mannequin-stage-col">
          <div
            ref={stageRef}
            className="mannequin-canvas"
            onClick={() => setActiveGarmentId(null)}
          >
            <div className="stage-hud-top" onClick={(e) => e.stopPropagation()}>
              {activePresetCostume ? (
                <>
                  <div className="mode-pill-group">
                    <span className="px-3 py-1 text-xs font-semibold text-[var(--ink-primary)]">
                      {t('系统预置套装')} · {activePresetCostume.title}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={clearPresetCostume}
                  >
                    {t('切回自组混搭')}
                  </button>
                </>
              ) : (
                <>
                  <div className="mode-pill-group">
                    {(
                      [
                        { id: 'mannequin' as CollageMode, label: t('人台组合') },
                        { id: 'magazine' as CollageMode, label: t('杂志平铺') },
                        { id: 'board' as CollageMode, label: t('自由画板') },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={composeMode === m.id ? 'is-active' : ''}
                        onClick={() => {
                          if (m.id === 'board') {
                            setBoardTransforms((prev) =>
                              Object.keys(prev).length > 0 ? prev : computeMannequinLayout(activeItems),
                            )
                          }
                          setComposeMode(m.id)
                        }}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <div className="stage-palette-pill" title={t('当前组合主色板 · 本地零算力')}>
                    <div className="palette-dots sm">
                      {activeItems.slice(0, 5).map((item) => (
                        <span key={item.id} style={{ background: item.colorHex || '#DDD5C7' }} />
                      ))}
                    </div>
                    <em>{t('{n}件', { n: activeItems.length })}</em>
                  </div>
                </>
              )}
            </div>

            {activePresetCostume ? (
              <div className="compose-preset-stage" onClick={(e) => e.stopPropagation()}>
                <img
                  src={referenceImageUrl(activePresetCostume.imageUrl)}
                  alt={activePresetCostume.title}
                  className="compose-preset-img"
                />
                <div className="compose-preset-bar">
                  <div className="compose-preset-info">
                    <strong>{activePresetCostume.title}</strong>
                    {activePresetCostume.tags && activePresetCostume.tags.length > 0 && (
                      <span>{activePresetCostume.tags.slice(0, 4).join(' · ')}</span>
                    )}
                  </div>
                  <div className="compose-preset-actions">
                    <button
                      type="button"
                      className="chip-btn sm"
                      onClick={() =>
                        void navigate({
                          to: '/wardrobe',
                          search: { rail: '套装', tab: 'preset' },
                        })
                      }
                    >
                      {t('换一套预置')}
                    </button>
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      onClick={() => requestTryOn({ presetCostume: activePresetCostume })}
                    >
                      <Icon name="spark" size={13} />
                      {t('直接 AI 试穿')}
                    </button>
                  </div>
                </div>
              </div>
            ) : activeItems.length === 0 ? (
              <div className="empty-catalog" style={{ height: '100%', alignContent: 'center' }}>
                <Icon name="hanger" size={30} />
                <strong>{t('画布暂无单品')}</strong>
                <p>{t('从下方或右侧挑选衣橱单品，零算力预览无头人台组合')}</p>
                <button
                  type="button"
                  className="btn-obsidian sm"
                  onClick={() => void navigate({ to: '/wardrobe', search: { rail: '全部' } })}
                >
                  <Icon name="plus" size={14} />
                  {t('前往衣橱录入')}
                </button>
              </div>
            ) : (
              <OutfitCollage
                items={activeItems}
                mode={composeMode}
                boardTransforms={boardTransforms}
                activeId={activeGarmentId}
                lockedIds={lockedIds}
                draggingId={draggingId}
                onSelectItem={(item) => {
                  setActiveGarmentId(item.id)
                  setActiveCat(getWardrobeItemCategory(item))
                  setTrayExpanded(true)
                }}
                onPointerDownItem={handlePointerDown}
                onPointerMoveItem={handlePointerMove}
                onPointerUpItem={() => setDraggingId(null)}
                onRemoveItem={(item) => {
                  toggleItemInOutfit(item)
                  setActiveGarmentId(null)
                }}
                onRotateItem={rotateItem}
              />
            )}

            {/* Active Selected Garment Micro Pill on Canvas */}
            {selectedStageItem && (
              <div className="stage-focus-pill" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="focus-step-btn"
                  onClick={() => cycleCategoryGarment(selectedStageItem, -1)}
                  title={t('上一件')}
                  aria-label={t('上一件')}
                >
                  <Icon name="chevronLeft" size={14} />
                </button>
                <span>
                  <strong>{selectedStageItem.currentVersion.name}</strong>
                </span>
                <button
                  type="button"
                  className="focus-step-btn"
                  onClick={() => cycleCategoryGarment(selectedStageItem, 1)}
                  title={t('下一件')}
                  aria-label={t('下一件')}
                >
                  <Icon name="chevron" size={14} />
                </button>
                <div className="focus-pill-btns">
                  <button
                    type="button"
                    className={lockedIds.includes(selectedStageItem.id) ? 'is-on' : ''}
                    onClick={() => toggleLock(selectedStageItem.id)}
                    title={t('锁定/解锁')}
                  >
                    <Icon
                      name={lockedIds.includes(selectedStageItem.id) ? 'lock' : 'unlock'}
                      size={13}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => rotateItem(selectedStageItem)}
                    title={t('旋转')}
                  >
                    <Icon name="rotate" size={13} />
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => {
                      toggleItemInOutfit(selectedStageItem)
                      setActiveGarmentId(null)
                    }}
                    title={t('脱下')}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Mobile + Tablet Dynamic Multi-Category Slot Tray */}
          <div className={`slot-tray ${trayExpanded ? 'is-open' : 'is-collapsed'}`}>
            <div className="slot-tray-head">
              <div
                className={`slot-cat-ribbon ${catsExpanded ? 'is-wrapped' : ''}`}
                role="tablist"
                aria-label={t('全品类切换')}
                onWheel={handleHorizontalWheel}
              >
                {categories.map((cat) => {
                  const count = activeWardrobe.filter((g) => getWardrobeItemCategory(g) === cat).length
                  const isWorn = activeItems.some((i) => getWardrobeItemCategory(i) === cat)
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={currentCat === cat}
                      className={`slot-cat-pill ${currentCat === cat ? 'is-active' : ''} ${
                        isWorn ? 'is-worn' : ''
                      }`}
                      onClick={() => {
                        setActiveCat(cat)
                        setTrayExpanded(true)
                        setCatsExpanded(false)
                      }}
                    >
                      <span>{cat}</span>
                      <em>{count}</em>
                      {isWorn && <i className="worn-dot" />}
                    </button>
                  )
                })}
              </div>
              <div className="tray-head-actions">
                <button
                  type="button"
                  className={`tray-util-btn ${catsExpanded ? 'is-active' : ''}`}
                  onClick={() => setCatsExpanded((v) => !v)}
                  title={catsExpanded ? t('收起品类') : t('展开全部品类')}
                  aria-label={t('展开全部品类')}
                >
                  <Icon name="grid" size={14} />
                </button>
                <button
                  type="button"
                  className={`tray-shuffle-fab ${shuffling ? 'is-spinning' : ''}`}
                  onClick={smartShuffle}
                  title={t('智能换一套（保留已锁定单品）')}
                  aria-label={t('随机换搭')}
                >
                  <Icon name="shuffle" size={15} />
                </button>
              </div>
            </div>

            {trayExpanded && (
              <div className="slot-tray-strip" onWheel={handleHorizontalWheel}>
                {wornInActiveCat && (
                  <button
                    type="button"
                    className="tray-clear-tile"
                    onClick={() => toggleItemInOutfit(wornInActiveCat)}
                    title={t('不穿{cat}', { cat: currentCat })}
                  >
                    <Icon name="x" size={16} />
                    <span>{t('不穿{cat}', { cat: currentCat })}</span>
                  </button>
                )}

                {activeCatGarments.length === 0 ? (
                  <button
                    type="button"
                    className="tray-empty-tile"
                    onClick={() => void navigate({ to: '/wardrobe', search: { rail: currentCat } })}
                  >
                    <Icon name="plus" size={16} />
                    <span>{t('衣橱暂无「{cat}」，去录入', { cat: currentCat })}</span>
                  </button>
                ) : (
                  activeCatGarments.map((item) => {
                    const worn = selectedIds.includes(item.id)
                    const locked = lockedIds.includes(item.id)
                    const careMuted = Boolean(item.wearStatus && item.wearStatus !== '可穿')
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        className={`tray-garment-tile ${worn ? 'is-worn' : ''} ${careMuted ? 'is-care-muted' : ''}`}
                        onClick={() => {
                          toggleItemInOutfit(item)
                          setActiveGarmentId(item.id)
                        }}
                      >
                        {careMuted && <span className="tray-care-tag">{item.wearStatus}</span>}
                        <img src={getWardrobeItemImage(item)} alt={item.currentVersion.name} />
                        <span>{item.currentVersion.name}</span>
                        {worn && (
                          <button
                            type="button"
                            className={`tray-lock-badge ${locked ? 'is-locked' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleLock(item.id)
                            }}
                            title={locked ? t('已锁定') : t('锁定此单品')}
                          >
                            <Icon name={locked ? 'lock' : 'unlock'} size={10} />
                          </button>
                        )}
                      </div>
                    )
                  })
                )}

                <button
                  type="button"
                  className="tray-more-tile"
                  onClick={() => {
                    setPickerQuery('')
                    setFullPickerOpen(true)
                  }}
                  title={t('打开全衣橱筛选更多单品')}
                >
                  <Icon name="wardrobe" size={16} />
                  <span>{t('更多衣服')}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Desktop Right Studio Panel */}
        <aside className="desktop-atelier-panel">
          <div className="panel-head-row">
            <div>
              <span className="eyebrow">MULTI-SLOT WARDROBE</span>
              <h3>{t('按品类挑单品')}</h3>
            </div>
            <button
              type="button"
              className={`chip-btn sm ${shuffling ? 'is-active' : ''}`}
              onClick={smartShuffle}
            >
              <Icon name="shuffle" size={13} />
              {t('换一套')}
            </button>
          </div>

          <div className="desktop-cat-pills">
            {categories.map((cat) => {
              const count = activeWardrobe.filter((g) => getWardrobeItemCategory(g) === cat).length
              const isWorn = activeItems.some((i) => getWardrobeItemCategory(i) === cat)
              return (
                <button
                  key={cat}
                  type="button"
                  className={`slot-cat-pill ${currentCat === cat ? 'is-active' : ''} ${
                    isWorn ? 'is-worn' : ''
                  }`}
                  onClick={() => setActiveCat(cat)}
                >
                  <span>{cat}</span>
                  <em>{count}</em>
                  {isWorn && <i className="worn-dot" />}
                </button>
              )
            })}
          </div>

          <div className="desktop-garment-grid">
            {activeCatGarments.length === 0 ? (
              <button
                type="button"
                className="tray-empty-tile is-wide"
                onClick={() => void navigate({ to: '/wardrobe', search: { rail: currentCat } })}
              >
                <Icon name="plus" size={16} />
                <span>{t('暂无「{cat}」，前往衣橱录入', { cat: currentCat })}</span>
              </button>
            ) : (
              activeCatGarments.map((item) => {
                const worn = selectedIds.includes(item.id)
                const locked = lockedIds.includes(item.id)
                const careMuted = Boolean(item.wearStatus && item.wearStatus !== '可穿')
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    className={`drawer-tile ${worn ? 'is-chosen' : ''} ${careMuted ? 'is-care-muted' : ''}`}
                    onClick={() => {
                      toggleItemInOutfit(item)
                      setActiveGarmentId(item.id)
                    }}
                  >
                    {careMuted && <span className="tray-care-tag">{item.wearStatus}</span>}
                    <img src={getWardrobeItemImage(item)} alt={item.currentVersion.name} />
                    <span>{item.currentVersion.name}</span>
                    {worn && (
                      <button
                        type="button"
                        className={`tray-lock-badge ${locked ? 'is-locked' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleLock(item.id)
                        }}
                      >
                        <Icon name={locked ? 'lock' : 'unlock'} size={10} />
                      </button>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <div className="panel-foot-actions">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setSaveName('')
                setSaveSheetOpen(true)
              }}
            >
              {t('存入衣橱套装')}
            </button>
            <button type="button" className="btn-obsidian" onClick={() => requestTryOn()}>
              <Icon name="spark" size={15} />
              {t('AI 试穿')}
            </button>
          </div>
        </aside>
      </div>

      {/* Save Outfit Sheet */}
      {saveSheetOpen && (
        <div className="sheet-backdrop" onClick={() => !savingOutfit && setSaveSheetOpen(false)}>
          <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('保存为衣橱套装')}</h3>
                <p>{t('将自动保存无头人台组合图及温区/风格/色板元数据')}</p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                disabled={savingOutfit}
                onClick={() => setSaveSheetOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>

            <div className="confirm-preview-row">
              <div className="confirm-mini-stage is-mannequin-bg">
                <OutfitCollage items={activeItems} mode={composeMode} boardTransforms={boardTransforms} compact />
              </div>
              <div className="confirm-meta">
                <strong>{t('自动生成元数据')}</strong>
                <span>{t('适穿温区：{range}', { range: aggMeta.tempRange || derivedMeta.tempRange })}</span>
                <div className="confirm-chips">
                  <span>{aggMeta.colorHarmonyLabel}</span>
                  {aggMeta.silhouetteNote && <span>{aggMeta.silhouetteNote}</span>}
                  {derivedMeta.styleTags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
                {aggMeta.weatherWarning && (
                  <small className="mt-1 block text-xs" style={{ color: '#9c5a20' }}>
                    {aggMeta.weatherWarning}
                  </small>
                )}
              </div>
            </div>

            <div className="detail-form">
              <div className="form-row">
                <label>{t('套装名称')}</label>
                <input
                  className="field-input"
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  placeholder={t('如：春雨松弛通勤、美术馆约会Look')}
                />
              </div>
              <div className="form-row">
                <label>{t('适用场合')}</label>
                <div className="chip-row-inline">
                  {OUTFIT_SCENES.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      className={`chip-btn sm ${saveScene === sc ? 'is-active' : ''}`}
                      onClick={() => setSaveScene(sc)}
                    >
                      {sc}
                    </button>
                  ))}
                </div>
              </div>
              <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={autoSynthesize}
                  onChange={(e) => setAutoSynthesize(e.target.checked)}
                />
                <span>{t('保存后在后台触发 AI 3D 立体套装合成（不影响立即可用拼图）')}</span>
              </label>
            </div>

            <div className="sheet-actions">
              <button
                type="button"
                className="btn-ghost"
                disabled={savingOutfit}
                onClick={() => setSaveSheetOpen(false)}
              >
                {t('取消')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                disabled={savingOutfit}
                onClick={() => void handleSaveOutfit()}
              >
                {savingOutfit ? t('正在导出并保存…') : t('确认存入衣橱')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Multi-Category Wardrobe Picker Sheet */}
      {fullPickerOpen && (
        <div className="sheet-backdrop" onClick={() => setFullPickerOpen(false)}>
          <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('全柜选衣 · 自由切换')}</h3>
                <p>{t('支持全部 {n} 个品类与关键词搜索，点击即刻上身', { n: categories.length })}</p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setFullPickerOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>

            <div className="rag-input-row">
              <Icon name="search" size={15} />
              <input
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder={t('搜索衣服名称、颜色或风格，如：衬衫、橄榄、牛仔…')}
              />
              {pickerQuery && (
                <button type="button" onClick={() => setPickerQuery('')}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>

            <div className="full-picker-split">
              <div className="full-picker-rail">
                {categories.map((cat) => {
                  const count = activeWardrobe.filter((g) => getWardrobeItemCategory(g) === cat).length
                  const worn = activeItems.some((i) => getWardrobeItemCategory(i) === cat)
                  return (
                    <button
                      key={cat}
                      type="button"
                      className={currentCat === cat && !pickerQuery ? 'is-active' : ''}
                      onClick={() => {
                        setPickerQuery('')
                        setActiveCat(cat)
                      }}
                    >
                      <span>{cat}</span>
                      <em>{count}</em>
                      {worn && <i className="worn-dot" />}
                    </button>
                  )
                })}
              </div>

              <div className="full-picker-grid">
                {pickerFilteredGarments.length === 0 ? (
                  <button
                    type="button"
                    className="tray-empty-tile is-wide"
                    onClick={() => {
                      setFullPickerOpen(false)
                      void navigate({ to: '/wardrobe', search: { rail: currentCat } })
                    }}
                  >
                    <Icon name="plus" size={16} />
                    <span>{t('该分类暂无单品，去衣橱录入')}</span>
                  </button>
                ) : (
                  pickerFilteredGarments.map((item) => {
                    const worn = selectedIds.includes(item.id)
                    const locked = lockedIds.includes(item.id)
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        className={`drawer-tile ${worn ? 'is-chosen' : ''}`}
                        onClick={() => {
                          toggleItemInOutfit(item)
                          setActiveGarmentId(item.id)
                        }}
                      >
                        <img src={getWardrobeItemImage(item)} alt={item.currentVersion.name} />
                        <span>{item.currentVersion.name}</span>
                        {worn && (
                          <button
                            type="button"
                            className={`tray-lock-badge ${locked ? 'is-locked' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleLock(item.id)
                            }}
                          >
                            <Icon name={locked ? 'lock' : 'unlock'} size={10} />
                          </button>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
