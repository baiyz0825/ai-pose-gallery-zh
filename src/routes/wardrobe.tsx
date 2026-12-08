import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { upsertCalendarEntry } from '@/api/atelier'
import {
  deleteOutfit,
  getOutfitSynthesizeJob,
  outfitsQuery,
  patchOutfit,
  startOutfitSynthesize,
  type Outfit,
} from '@/api/outfits'
import {
  archiveWardrobeItem,
  createWardrobeCategory,
  getWardrobeStandardizeJob,
  patchWardrobeItem,
  restoreWardrobeItem,
  startWardrobeItemStandardize,
  wardrobeHealthQuery,
  wardrobeItemsQuery,
  wearWardrobeItem,
} from '@/api/wardrobe'
import { costumesQuery, isNsfwCostume } from '@/api/gallery'
import { Icon } from '@/components/atelier/Icons'
import { OutfitCollage } from '@/components/atelier/OutfitCollage'
import { OutfitEditorSheet } from '@/components/atelier/OutfitEditorSheet'
import { PresetCostumesBrowser } from '@/components/atelier/PresetCostumesBrowser'
import { SmartImportSheet } from '@/components/atelier/SmartImportSheet'
import { costumeName, localSearchText, t } from '@/i18n'
import {
  getWardrobeItemCategory,
  getWardrobeItemImage,
  isItemArchived,
  isItemIdle,
} from '@/lib/composeRules'
import {
  buildGarmentZhPrompt,
  readGarmentAttributes,
  type GarmentAttributes,
  type GarmentFit,
  type GarmentLength,
  type GarmentThickness,
  type GarmentWeatherFlag,
} from '@/lib/garmentMeta'
import { useAtelier } from '@/store/atelierStore'
import { useStudio } from '@/store/studioStore'
import type { CreateWardrobeVersionPayload, WardrobeCategory, WardrobeItem, WardrobeSeason, WardrobeStatus, WardrobeWearStatus } from '@/types/wardrobe'

type WardrobeFilterStatus = 'active' | 'idle' | 'archived'

export type WardrobeFilters = {
  query: string
  category: string
  status: WardrobeFilterStatus
}

export function filterWardrobeItems(items: WardrobeItem[], filters: WardrobeFilters): WardrobeItem[] {
  const query = filters.query.trim().toLowerCase()
  return items.filter((item) => {
    const version = item.currentVersion
    const isArchived = item.status === 'archived' || version.status === 'archived'
    if (filters.status === 'archived') {
      if (!isArchived) return false
    } else if (filters.status === 'idle') {
      if (isArchived || !isItemIdle(item)) return false
    } else {
      if (isArchived) return false
    }
    if (
      filters.category !== 'all' &&
      version.category !== filters.category &&
      getWardrobeItemCategory(item) !== filters.category
    ) {
      return false
    }
    if (!query) return true

    const searchable = [
      item.id,
      item.slug,
      version.name,
      version.category,
      getWardrobeItemCategory(item),
      item.colorName ?? '',
      item.material ?? '',
      ...version.tags,
      typeof version.attributes === 'string' ? version.attributes : JSON.stringify(version.attributes ?? ''),
    ]
      .join(' ')
      .toLowerCase()
    return searchable.includes(query)
  })
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function buildWardrobeVersionPayload(
  form: {
    name: string
    category: WardrobeCategory
    status: WardrobeStatus
    tags: string[]
    attributes: unknown | undefined
    assetId: string
  },
  current: WardrobeItem['currentVersion'],
): CreateWardrobeVersionPayload | null {
  const payload: CreateWardrobeVersionPayload = {}
  if (form.name !== current.name) payload.name = form.name
  if (form.category !== current.category) payload.category = form.category
  if (form.status !== current.status) payload.status = form.status
  if (!valuesEqual(form.tags, current.tags)) payload.tags = form.tags
  if (!valuesEqual(form.attributes, current.attributes)) {
    payload.attributes = form.attributes === undefined ? null : form.attributes
  }
  if (form.assetId !== current.assetId) payload.assetId = form.assetId
  return Object.keys(payload).length === 0 ? null : payload
}

function todayIsoDate(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export const Route = createFileRoute('/wardrobe')({
  staticData: { title: '衣橱' },
  validateSearch: (search: Record<string, unknown>): { rail?: string; tab?: 'mine' | 'preset' } => ({
    rail: typeof search.rail === 'string' ? search.rail : undefined,
    tab: search.tab === 'preset' ? 'preset' : search.tab === 'mine' ? 'mine' : undefined,
  }),
  component: WardrobePageRoute,
})

function WardrobePageRoute() {
  const search = Route.useSearch()
  return <WardrobeAssetPage initialRail={search.rail || '全部'} initialTab={search.tab || 'mine'} />
}

export function WardrobeAssetPage({
  initialRail = '全部',
  initialTab = 'mine',
}: {
  initialRail?: string
  initialTab?: 'mine' | 'preset'
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { safeMode } = useStudio()
  const {
    categories,
    selectedIds,
    toggleItemInOutfit,
    applySelection,
    requestTryOn,
  } = useAtelier()

  const [activeRail, setActiveRail] = useState<string>(initialRail)
  const [outfitSubTab, setOutfitSubTab] = useState<'mine' | 'preset'>(initialTab)
  const [statusFilter, setStatusFilter] = useState<WardrobeFilterStatus>('active')
  const [outfitSceneFilter, setOutfitSceneFilter] = useState<string>('全部')
  const [seasonFilter, setSeasonFilter] = useState<'全部' | WardrobeSeason>('全部')
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [detailItem, setDetailItem] = useState<WardrobeItem | null>(null)
  const detailItemIdRef = useRef<string | null>(null)
  const [detailNameDraft, setDetailNameDraft] = useState('')
  const [detailMaterialDraft, setDetailMaterialDraft] = useState('')
  const [detailSizeDraft, setDetailSizeDraft] = useState('')
  const [detailAttrsDraft, setDetailAttrsDraft] = useState<GarmentAttributes>({})
  const [detailViewMode, setDetailViewMode] = useState<'cutout' | 'white' | 'original'>('cutout')
  const [standardizingItemId, setStandardizingItemId] = useState<string | null>(null)
  const stdTimerRef = useRef<number | null>(null)
  const [detailOutfit, setDetailOutfit] = useState<Outfit | null>(null)
  const detailOutfitIdRef = useRef<string | null>(null)
  const [confirmDeleteOutfitId, setConfirmDeleteOutfitId] = useState<string | null>(null)
  const [outfitViewMode, setOutfitViewMode] = useState<'synthesized' | 'collage' | 'tryon'>('collage')
  const [synthesizingOutfitId, setSynthesizingOutfitId] = useState<string | null>(null)
  const outfitSynthTimerRef = useRef<number | null>(null)
  const [editorTarget, setEditorTarget] = useState<{
    isNew: boolean
    id?: string
    name: string
    scene: string
    itemIds: string[]
  } | null>(null)
  const [healthOpen, setHealthOpen] = useState(false)
  const [newCatOpen, setNewCatOpen] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => {
    setActiveRail(initialRail)
    if (initialTab) {
      setOutfitSubTab(initialTab)
    }
  }, [initialRail, initialTab])

  useEffect(() => {
    detailItemIdRef.current = detailItem?.id ?? null
    if (detailItem) {
      setDetailNameDraft(detailItem.currentVersion.name)
      setDetailMaterialDraft(detailItem.material ?? '')
      setDetailSizeDraft(detailItem.size ?? '')
      setDetailAttrsDraft(readGarmentAttributes(detailItem))
      setDetailViewMode(
        detailItem.currentVersion.cutoutContentUrl
          ? 'cutout'
          : detailItem.currentVersion.standardizedContentUrl
            ? 'white'
            : 'original',
      )
    }
  }, [detailItem])

  useEffect(() => {
    detailOutfitIdRef.current = detailOutfit?.id ?? null
  }, [detailOutfit])

  useEffect(() => {
    return () => {
      if (stdTimerRef.current !== null) {
        window.clearInterval(stdTimerRef.current)
        stdTimerRef.current = null
      }
      if (outfitSynthTimerRef.current !== null) {
        window.clearInterval(outfitSynthTimerRef.current)
        outfitSynthTimerRef.current = null
      }
    }
  }, [])

  const includeArchived = statusFilter === 'archived'
  const itemsQueryRes = useQuery({ ...wardrobeItemsQuery(includeArchived), retry: false })
  const activeOnlyQueryRes = useQuery({ ...wardrobeItemsQuery(false), retry: false })
  const outfitsQueryRes = useQuery({ ...outfitsQuery, retry: false })
  const costumesQueryRes = useQuery({ ...costumesQuery, retry: false })
  const healthQueryRes = useQuery({ ...wardrobeHealthQuery, enabled: healthOpen, retry: false })
  const [livePresetCount, setLivePresetCount] = useState<number | null>(null)

  const items = useMemo(() => itemsQueryRes.data ?? [], [itemsQueryRes.data])
  const allActiveItems = useMemo(() => activeOnlyQueryRes.data ?? [], [activeOnlyQueryRes.data])
  const outfits = useMemo(() => outfitsQueryRes.data ?? [], [outfitsQueryRes.data])

  const idleItems = useMemo(() => allActiveItems.filter((g) => isItemIdle(g)), [allActiveItems])

  const searchMatchedGarments = useMemo(() => {
    const byStatus = filterWardrobeItems(items, {
      query,
      category: 'all',
      status: statusFilter,
    })
    return byStatus.filter((item) => {
      if (seasonFilter !== '全部') {
        const s = item.season || '四季'
        if (s !== seasonFilter && s !== '四季') return false
      }
      return true
    })
  }, [items, query, statusFilter, seasonFilter])

  const filteredItems = useMemo(() => {
    if (activeRail === '全部' || activeRail === '套装') return searchMatchedGarments
    return searchMatchedGarments.filter(
      (item) =>
        item.currentVersion.category === activeRail ||
        getWardrobeItemCategory(item) === activeRail,
    )
  }, [searchMatchedGarments, activeRail])

  const resolveOutfitItems = (outfit: Outfit): WardrobeItem[] => {
    const byId = new Map(allActiveItems.map((i) => [i.id, i]))
    const resolved: WardrobeItem[] = []
    for (const m of outfit.currentVersion?.members ?? []) {
      const found = m.wardrobeItemId ? byId.get(m.wardrobeItemId) : undefined
      if (found) {
        resolved.push(found)
      } else {
        const snap = (m.snapshot ?? {}) as Record<string, unknown>
        resolved.push({
          id: m.wardrobeItemId || m.wardrobeItemVersionId,
          slug: m.slot,
          status: 'confirmed',
          createdAt: m.createdAt,
          currentVersion: {
            id: m.wardrobeItemVersionId,
            version: 1,
            assetId: String(snap.assetId ?? ''),
            assetContentUrl: m.assetContentUrl || (snap.assetId ? `/api/assets/${String(snap.assetId)}/content` : ''),
            name: String(snap.name ?? m.slot),
            category: String(snap.category ?? m.slot),
            status: 'confirmed',
            tags: Array.isArray(snap.tags) ? (snap.tags as string[]) : [],
            createdAt: m.createdAt,
          },
        })
      }
    }
    return resolved
  }

  const filteredOutfits = useMemo(() => {
    const q = query.trim().toLowerCase()
    return outfits.filter((o) => {
      const hasTryOn = Boolean(o.tryOnImageUrl)
      if (outfitSceneFilter === '已试穿' && !hasTryOn) return false
      if (outfitSceneFilter === '仅原图' && hasTryOn) return false
      if (
        outfitSceneFilter !== '全部' &&
        outfitSceneFilter !== '已试穿' &&
        outfitSceneFilter !== '仅原图' &&
        !(o.scene || '').includes(outfitSceneFilter)
      ) {
        return false
      }
      if (q) {
        const contained = resolveOutfitItems(o)
        const hay = [
          o.name,
          o.scene || '',
          o.season || '',
          o.tempRange || '',
          o.notes || '',
          ...(o.styleTags || []),
          ...contained.flatMap((g) => [
            g.currentVersion.name,
            g.colorName || '',
            getWardrobeItemCategory(g),
            ...g.currentVersion.tags,
          ]),
        ]
          .join(' ')
          .toLowerCase()
        return hay.includes(q)
      }
      return true
    })
  }, [outfits, outfitSceneFilter, query, allActiveItems])

  const defaultPresetMatchedCount = useMemo(() => {
    const allCostumes = costumesQueryRes.data ?? []
    const visible = safeMode ? allCostumes.filter((c) => !isNsfwCostume(c)) : allCostumes
    const q = query.trim().toLowerCase()
    if (!q) return visible.length
    return visible.filter((item) =>
      `${item.检索} ${item.id} ${localSearchText([costumeName(item), item.分类, ...(item.标签 || [])])}`
        .toLowerCase()
        .includes(q),
    ).length
  }, [costumesQueryRes.data, safeMode, query])

  const effectivePresetCount =
    activeRail === '套装' && outfitSubTab === 'preset' && livePresetCount !== null
      ? livePresetCount
      : defaultPresetMatchedCount
  const myOutfitCount = filteredOutfits.length
  const totalOutfitsCount = myOutfitCount + effectivePresetCount
  const garmentTotalCount = searchMatchedGarments.length
  const wardrobeGrandTotal = garmentTotalCount + totalOutfitsCount

  const invalidateWardrobe = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
      queryClient.invalidateQueries({ queryKey: ['wardrobe', 'categories'] }),
      queryClient.invalidateQueries({ queryKey: ['wardrobe', 'health'] }),
    ])
  }

  const handlePatchDetail = async (item: WardrobeItem, patch: Parameters<typeof patchWardrobeItem>[1]) => {
    try {
      const updated = await patchWardrobeItem(item.id, patch)
      setDetailItem(updated)
      await invalidateWardrobe()
      return updated
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('更新单品失败'))
      return null
    }
  }

  const handleSaveNameBlur = async () => {
    if (!detailItem) return
    const nextName = detailNameDraft.trim()
    if (!nextName || nextName === detailItem.currentVersion.name) return
    const updated = await handlePatchDetail(detailItem, { name: nextName })
    if (updated) toast.success(t('已保存名称修改'))
  }

  const handleAddCategory = async () => {
    const trimmed = newCatName.trim()
    if (!trimmed) return
    try {
      await createWardrobeCategory(trimmed)
      await queryClient.invalidateQueries({ queryKey: ['wardrobe', 'categories'] })
      setActiveRail(trimmed)
      setNewCatOpen(false)
      toast.success(t('已新增衣橱分类「{name}」', { name: trimmed }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('创建分类失败'))
    }
  }

  const handleDeleteOutfit = async (id: string) => {
    try {
      await deleteOutfit(id)
      await queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
      setConfirmDeleteOutfitId(null)
      setDetailOutfit(null)
      toast.success(t('已删除衣橱套装'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('删除套装失败'))
    }
  }

  const handleLogOutfitToday = async (outfit: Outfit) => {
    const outfitItems = resolveOutfitItems(outfit)
    try {
      await upsertCalendarEntry(todayIsoDate(), {
        name: outfit.name,
        itemIds: outfitItems.map((i) => i.id),
        outfitId: outfit.id,
        tryOnAssetId: outfit.tryOnAssetId ?? undefined,
        weather: outfit.tempRange || '18°C 多云',
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['atelier', 'calendar'] }),
        queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] }),
        invalidateWardrobe(),
      ])
      toast.success(t('已记录至今日穿搭日历'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('日历打卡失败'))
    }
  }

  const healthSummary = healthQueryRes.data ?? {
    score: Math.min(
      100,
      Math.round(
        60 +
          Math.min(20, new Set(allActiveItems.map(getWardrobeItemCategory)).size * 4) +
          (allActiveItems.length > 0 ? (1 - idleItems.length / allActiveItems.length) * 15 : 15) +
          Math.min(5, outfits.length),
      ),
    ),
    activeCount: allActiveItems.length,
    outfitCount: outfits.length,
    idleCount: idleItems.length,
    idleItems,
    categoryDistribution: {},
    statusDistribution: {},
  }

  return (
    <section className="page-shell is-wardrobe">
      <header className="app-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className={`topbar-icon-btn ${searchOpen ? 'is-active' : ''}`}
            onClick={() => setSearchOpen((v) => !v)}
            aria-label={t('智能搜索衣橱与套装')}
          >
            <Icon name="search" size={19} />
          </button>
        </div>

        <div className="topbar-center">
          <h1 className="topbar-title">
            {activeRail === '套装' ? t('衣橱套装') : t('我的衣橱')}{' '}
            <span>{activeRail === '套装' ? totalOutfitsCount : wardrobeGrandTotal}</span>
          </h1>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="topbar-icon-btn"
            onClick={() => setHealthOpen(true)}
            title={t('衣橱健康度与统计')}
            aria-label={t('更多')}
          >
            <Icon name="more" size={19} />
          </button>
          {activeRail === '套装' ? (
            <button
              type="button"
              className="topbar-pill-btn"
              onClick={() =>
                setEditorTarget({
                  isNew: true,
                  name: t('新建套装 {n}', { n: outfits.length + 1 }),
                  scene: '日常通勤',
                  itemIds: selectedIds,
                })
              }
            >
              <Icon name="plus" size={14} />
              {t('新建')}
            </button>
          ) : (
            <button
              type="button"
              className="topbar-pill-btn"
              onClick={() => setImportOpen(true)}
            >
              <Icon name="plus" size={14} />
              {t('录入')}
            </button>
          )}
        </div>
      </header>

      {searchOpen && (
        <div className="wardrobe-search-bar">
          <Icon name="search" size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              activeRail === '套装'
                ? t('智能搜索套装：如 通勤、18°C、法式、风衣、橄榄绿…')
                : t('智能搜索单品：名称、颜色、面料、场景标签…')
            }
            autoFocus
          />
          {query && (
            <button type="button" onClick={() => setQuery('')}>
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
      )}

      <div className="wardrobe-split">
        <nav className="wardrobe-rail-nav" aria-label={t('衣橱资产分类')}>
          <button
            type="button"
            className={activeRail === '全部' ? 'is-active' : ''}
            onClick={() => setActiveRail('全部')}
          >
            <span>{t('全部')}</span>
            <em>{wardrobeGrandTotal}</em>
          </button>

          <button
            type="button"
            className={`rail-outfits-item ${activeRail === '套装' ? 'is-active' : ''}`}
            onClick={() => setActiveRail('套装')}
          >
            <span>{t('套装')}</span>
            <em>{totalOutfitsCount}</em>
          </button>

          <div className="rail-divider" />

          {categories.map((cat) => {
            const count = searchMatchedGarments.filter((g) => getWardrobeItemCategory(g) === cat).length
            return (
              <button
                key={cat}
                type="button"
                className={activeRail === cat ? 'is-active' : ''}
                onClick={() => setActiveRail(cat)}
              >
                <span>{cat}</span>
                <em>{count}</em>
              </button>
            )
          })}

          <button
            type="button"
            className="rail-add-cat"
            onClick={() => {
              setNewCatName('')
              setNewCatOpen(true)
            }}
          >
            <Icon name="plus" size={12} />
            <span>{t('分类')}</span>
          </button>
        </nav>

        <div className="wardrobe-catalog-pane">
          {activeRail === '套装' ? (
            <>
              <div className="outfit-subtabs" role="tablist" aria-label={t('套装来源切换')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={outfitSubTab === 'mine'}
                  className={`outfit-subtab-btn ${outfitSubTab === 'mine' ? 'is-active' : ''}`}
                  onClick={() => setOutfitSubTab('mine')}
                >
                  {t('我的自组套装 ({n})', { n: myOutfitCount })}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={outfitSubTab === 'preset'}
                  className={`outfit-subtab-btn ${outfitSubTab === 'preset' ? 'is-active' : ''}`}
                  onClick={() => setOutfitSubTab('preset')}
                >
                  {t('系统预置套装 ({n})', { n: effectivePresetCount })}
                </button>
              </div>

              {outfitSubTab === 'preset' ? (
                <PresetCostumesBrowser
                  searchQuery={query}
                  onCountChange={({ totalMatched }) => setLivePresetCount(totalMatched)}
                />
              ) : (
                <>
                  <div className="catalog-filter-row">
                    {['全部', '已试穿', '仅原图', '通勤', '约会', '周末', '正式'].map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`chip-btn sm ${outfitSceneFilter === f ? 'is-active' : ''}`}
                        onClick={() => setOutfitSceneFilter(f)}
                      >
                        {t(f)}
                      </button>
                    ))}
                  </div>

                  {filteredOutfits.length === 0 ? (
                    <div className="empty-catalog">
                      <Icon name="layers" size={26} />
                      <strong>{t('未找到匹配的套装')}</strong>
                      <p>{t('试试清空搜索词，或在搭配台组合后一键保存')}</p>
                    </div>
                  ) : (
                    <div className="catalog-grid">
                      {filteredOutfits.map((outfit) => {
                        const outfitItems = resolveOutfitItems(outfit)
                        return (
                          <article
                            key={outfit.id}
                            className="catalog-card"
                            onClick={() => {
                              setOutfitViewMode(outfit.synthesizedImageUrl ? 'synthesized' : 'collage')
                              setDetailOutfit(outfit)
                            }}
                          >
                            <div className="catalog-card-stage is-mannequin-bg is-tight">
                              {outfit.synthesizedImageUrl ? (
                                <img src={outfit.synthesizedImageUrl} alt={outfit.name} />
                              ) : outfitItems.length > 0 ? (
                                <OutfitCollage items={outfitItems} mode="mannequin" compact />
                              ) : outfit.canonicalImageUrl ? (
                                <img src={outfit.canonicalImageUrl} alt={outfit.name} />
                              ) : null}
                              <span
                                className={`catalog-status-tag ${
                                  outfit.tryOnImageUrl ? 'is-tried' : ''
                                }`}
                              >
                                {outfit.tryOnImageUrl
                                  ? t('有试穿图')
                                  : outfit.synthesizedImageUrl
                                    ? t('立体套装')
                                    : t('拼图草稿')}
                              </span>
                              <button
                                type="button"
                                className={`catalog-heart ${outfit.favorite ? 'is-fav' : ''}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void patchOutfit(outfit.id, { favorite: !outfit.favorite }).then(() =>
                                    queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] }),
                                  )
                                }}
                              >
                                <Icon name="heart" size={14} filled={Boolean(outfit.favorite)} />
                              </button>
                            </div>
                            <div className="catalog-card-foot">
                              <strong>{outfit.name}</strong>
                              <span>
                                {outfit.tempRange || '18°C – 24°C'} ·{' '}
                                {t('穿 {n} 次', { n: outfit.wearCount ?? 0 })}
                              </span>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div className="catalog-filter-row">
                <button
                  type="button"
                  className={`chip-btn sm ${statusFilter === 'active' ? 'is-active' : ''}`}
                  onClick={() => setStatusFilter('active')}
                >
                  {t('在柜')}
                </button>
                <button
                  type="button"
                  className={`chip-btn sm ${statusFilter === 'idle' ? 'is-active' : ''}`}
                  onClick={() => setStatusFilter('idle')}
                >
                  {t('闲置 ({n})', { n: idleItems.length })}
                </button>
                <button
                  type="button"
                  className={`chip-btn sm ${statusFilter === 'archived' ? 'is-active' : ''}`}
                  onClick={() => setStatusFilter('archived')}
                >
                  {t('归档')}
                </button>
                <button
                  type="button"
                  className={`chip-btn sm ${seasonFilter !== '全部' ? 'is-active' : ''}`}
                  onClick={() => {
                    const order: ('全部' | WardrobeSeason)[] = ['全部', '春秋', '夏季', '冬季', '四季']
                    setSeasonFilter(order[(order.indexOf(seasonFilter) + 1) % order.length])
                  }}
                >
                  {seasonFilter === '全部' ? t('全部季节') : seasonFilter}
                </button>
              </div>

              {activeRail === '全部' && totalOutfitsCount > 0 && (
                <button
                  type="button"
                  className="mb-3 flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-left text-xs transition hover:border-[var(--border-strong)]"
                  onClick={() => setActiveRail('套装')}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon name="layers" size={15} />
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {t('含 {total} 套套装（自组 {mine} · 预置 {preset}）', {
                        total: totalOutfitsCount,
                        mine: myOutfitCount,
                        preset: effectivePresetCount,
                      })}
                    </span>
                  </div>
                  <span className="shrink-0 font-semibold text-[var(--accent)]">
                    {t('查看套装')} →
                  </span>
                </button>
              )}

              {filteredItems.length === 0 ? (
                <div className="empty-catalog">
                  <Icon name="hanger" size={28} />
                  <strong>{t('「{rail}」下暂无单品', { rail: activeRail })}</strong>
                  <p>{t('点击右上角「录入」拍照上传，自动透明抠图归类')}</p>
                  <button
                    type="button"
                    className="btn-obsidian sm"
                    onClick={() => setImportOpen(true)}
                  >
                    <Icon name="plus" size={14} />
                    {t('录入新单品')}
                  </button>
                </div>
              ) : (
                <div className="catalog-grid">
                  {filteredItems.map((item) => {
                    const inOutfit = selectedIds.includes(item.id)
                    const wearStatus = item.wearStatus || '可穿'
                    const idleDays = item.lastWornDays
                    return (
                      <article
                        key={item.id}
                        className="catalog-card"
                        onClick={() => setDetailItem(item)}
                      >
                        <div className="catalog-card-stage">
                          <img src={getWardrobeItemImage(item)} alt={item.currentVersion.name} />
                          <button
                            type="button"
                            className={`catalog-heart ${item.favorite ? 'is-fav' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              void patchWardrobeItem(item.id, { favorite: !item.favorite }).then(() =>
                                invalidateWardrobe(),
                              )
                            }}
                            aria-label={t('收藏')}
                          >
                            <Icon name="heart" size={14} filled={Boolean(item.favorite)} />
                          </button>
                          {wearStatus !== '可穿' && (
                            <span className="catalog-status-tag">{wearStatus}</span>
                          )}
                          {wearStatus === '可穿' && typeof idleDays === 'number' && idleDays >= 90 && (
                            <span className="catalog-status-tag is-idle">
                              {t('{n}天未穿', { n: idleDays })}
                            </span>
                          )}
                          {!isItemArchived(item) && (
                            <button
                              type="button"
                              className={`catalog-quick-add ${inOutfit ? 'is-in' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleItemInOutfit(item)
                              }}
                              title={inOutfit ? t('已在搭配台') : t('加入搭配台')}
                            >
                              <Icon name={inOutfit ? 'check' : 'plus'} size={13} />
                            </button>
                          )}
                        </div>
                        <div className="catalog-card-foot">
                          <strong>{item.currentVersion.name}</strong>
                          <span>
                            <i style={{ background: item.colorHex || '#DDD5C7' }} />
                            {t('穿 {n} 次', { n: item.wearCount ?? 0 })}
                          </span>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Rich Outfit Detail Sheet */}
      {detailOutfit && (
        <div className="sheet-backdrop" onClick={() => setDetailOutfit(null)}>
          <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{detailOutfit.name}</h3>
                <p>
                  {detailOutfit.scene || '日常通勤'} · {detailOutfit.tempRange || '18°C – 24°C'} ·{' '}
                  {t('已穿 {n} 次', { n: detailOutfit.wearCount ?? 0 })}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="icon-circle-btn"
                  style={{ color: 'var(--danger)' }}
                  title={t('删除套装')}
                  onClick={() => setConfirmDeleteOutfitId(detailOutfit.id)}
                >
                  <Icon name="trash" size={15} />
                </button>
                <button
                  type="button"
                  className="icon-circle-btn"
                  onClick={() => setDetailOutfit(null)}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            </div>

            {confirmDeleteOutfitId === detailOutfit.id && (
              <div className="confirm-preview-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="text-xs font-medium">{t('确认删除此衣橱套装？操作不可撤销')}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={() => setConfirmDeleteOutfitId(null)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type="button"
                    className="btn-danger-ghost"
                    onClick={() => void handleDeleteOutfit(detailOutfit.id)}
                  >
                    {t('确认删除')}
                  </button>
                </div>
              </div>
            )}

            <div className="dual-visual-switch">
              <button
                type="button"
                className={outfitViewMode === 'synthesized' ? 'is-active' : ''}
                onClick={() => setOutfitViewMode('synthesized')}
              >
                {t('立体套装图')}
              </button>
              <button
                type="button"
                className={outfitViewMode === 'collage' ? 'is-active' : ''}
                onClick={() => setOutfitViewMode('collage')}
              >
                {t('拼图草稿')}
              </button>
              <button
                type="button"
                className={outfitViewMode === 'tryon' ? 'is-active' : ''}
                onClick={() => setOutfitViewMode('tryon')}
              >
                {t('真人试穿成片')}{' '}
                {detailOutfit.tryOnImageUrl ? t('· 已生成') : t('· 未生成')}
              </button>
            </div>

            <div className="outfit-detail-stage is-mannequin-bg">
              {outfitViewMode === 'tryon' ? (
                detailOutfit.tryOnImageUrl ? (
                  <img
                    src={detailOutfit.tryOnImageUrl}
                    alt={detailOutfit.name}
                    className="editorial-photo"
                  />
                ) : (
                  <div className="untryon-placeholder">
                    <Icon name="spark" size={24} />
                    <strong>{t('尚未生成真人试穿图')}</strong>
                    <p>{t('套装原图为本地无头组合；确认算力后即可生成你的真人试穿成片')}</p>
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      onClick={() => {
                        const target = detailOutfit
                        const itemsResolved = resolveOutfitItems(target)
                        setDetailOutfit(null)
                        requestTryOn({
                          items: itemsResolved,
                          outfitId: target.id,
                          outfitVersionId: target.currentVersion.id,
                        })
                      }}
                    >
                      {t('立即 AI 试穿')}
                    </button>
                  </div>
                )
              ) : outfitViewMode === 'synthesized' ? (
                detailOutfit.synthesizedImageUrl ? (
                  <img
                    src={detailOutfit.synthesizedImageUrl}
                    alt={detailOutfit.name}
                    className="editorial-photo"
                  />
                ) : (
                  <div className="untryon-placeholder">
                    <Icon name="layers" size={24} />
                    <strong>{t('尚未合成 3D 立体套装图')}</strong>
                    <p>{t('将多件单品融合为统一光影的无头人台立体套装图，后续试穿还原更自然')}</p>
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      disabled={synthesizingOutfitId === detailOutfit.id}
                      onClick={async () => {
                        const targetId = detailOutfit.id
                        try {
                          setSynthesizingOutfitId(targetId)
                          const job = await startOutfitSynthesize(targetId)
                          if (outfitSynthTimerRef.current !== null) {
                            window.clearInterval(outfitSynthTimerRef.current)
                          }
                          outfitSynthTimerRef.current = window.setInterval(async () => {
                            try {
                              const latest = await getOutfitSynthesizeJob(job.jobId)
                              if (latest.status === 'done') {
                                if (outfitSynthTimerRef.current !== null) {
                                  window.clearInterval(outfitSynthTimerRef.current)
                                  outfitSynthTimerRef.current = null
                                }
                                setSynthesizingOutfitId(null)
                                if (latest.outfit && detailOutfitIdRef.current === targetId) {
                                  setDetailOutfit(latest.outfit)
                                  setOutfitViewMode('synthesized')
                                }
                                await queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
                                toast.success(t('已完成 AI 立体套装合成'))
                              } else if (latest.status === 'failed') {
                                if (outfitSynthTimerRef.current !== null) {
                                  window.clearInterval(outfitSynthTimerRef.current)
                                  outfitSynthTimerRef.current = null
                                }
                                setSynthesizingOutfitId(null)
                                toast.error(latest.error || t('AI 立体套装合成失败'))
                              }
                            } catch {
                              if (outfitSynthTimerRef.current !== null) {
                                window.clearInterval(outfitSynthTimerRef.current)
                                outfitSynthTimerRef.current = null
                              }
                              setSynthesizingOutfitId(null)
                            }
                          }, 2500)
                        } catch (err) {
                          setSynthesizingOutfitId(null)
                          toast.error(err instanceof Error ? err.message : t('启动立体套装合成失败'))
                        }
                      }}
                    >
                      {synthesizingOutfitId === detailOutfit.id ? t('立体套装合成中…') : t('AI 立体合成套装图')}
                    </button>
                  </div>
                )
              ) : (
                <OutfitCollage items={resolveOutfitItems(detailOutfit)} mode="mannequin" />
              )}
            </div>

            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {detailOutfit.aggregatedMeta?.colorHarmonyLabel && (
                  <span className="meta-tag-pill">
                    {detailOutfit.aggregatedMeta.colorHarmonyLabel}
                  </span>
                )}
                {detailOutfit.aggregatedMeta?.silhouetteNote && (
                  <span className="meta-tag-pill">
                    {detailOutfit.aggregatedMeta.silhouetteNote}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="chip-btn sm"
                disabled={synthesizingOutfitId === detailOutfit.id}
                onClick={async () => {
                  const targetId = detailOutfit.id
                  try {
                    setSynthesizingOutfitId(targetId)
                    const job = await startOutfitSynthesize(targetId)
                    if (outfitSynthTimerRef.current !== null) {
                      window.clearInterval(outfitSynthTimerRef.current)
                    }
                    outfitSynthTimerRef.current = window.setInterval(async () => {
                      try {
                        const latest = await getOutfitSynthesizeJob(job.jobId)
                        if (latest.status === 'done') {
                          if (outfitSynthTimerRef.current !== null) {
                            window.clearInterval(outfitSynthTimerRef.current)
                            outfitSynthTimerRef.current = null
                          }
                          setSynthesizingOutfitId(null)
                          if (latest.outfit && detailOutfitIdRef.current === targetId) {
                            setDetailOutfit(latest.outfit)
                            setOutfitViewMode('synthesized')
                          }
                          await queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
                          toast.success(t('已完成 AI 立体套装合成'))
                        } else if (latest.status === 'failed') {
                          if (outfitSynthTimerRef.current !== null) {
                            window.clearInterval(outfitSynthTimerRef.current)
                            outfitSynthTimerRef.current = null
                          }
                          setSynthesizingOutfitId(null)
                          toast.error(latest.error || t('AI 立体套装合成失败'))
                        }
                      } catch {
                        if (outfitSynthTimerRef.current !== null) {
                          window.clearInterval(outfitSynthTimerRef.current)
                          outfitSynthTimerRef.current = null
                        }
                        setSynthesizingOutfitId(null)
                      }
                    }, 2500)
                  } catch (err) {
                    setSynthesizingOutfitId(null)
                    toast.error(err instanceof Error ? err.message : t('启动立体套装合成失败'))
                  }
                }}
              >
                <Icon name="spark" size={12} />
                {synthesizingOutfitId === detailOutfit.id
                  ? t('立体套装合成中…')
                  : detailOutfit.synthesizedImageUrl
                    ? t('重新 AI 立体合成')
                    : t('AI 立体合成套装图')}
              </button>
            </div>

            {detailOutfit.aggregatedMeta?.weatherWarning && (
              <p className="meta-note-text mb-2" style={{ color: '#9c5a20' }}>
                {detailOutfit.aggregatedMeta.weatherWarning}
              </p>
            )}

            <div className="meta-grid-4">
              <div>
                <small>{t('适穿温区')}</small>
                <strong>{detailOutfit.tempRange || detailOutfit.aggregatedMeta?.tempRange || '18°C – 24°C'}</strong>
              </div>
              <div>
                <small>{t('适用季节')}</small>
                <strong>{detailOutfit.season || '春秋'}</strong>
              </div>
              <div>
                <small>{t('穿着统计')}</small>
                <strong>{t('{n} 次', { n: detailOutfit.wearCount ?? 0 })}</strong>
              </div>
              <div>
                <small>{t('最近穿着')}</small>
                <strong>{detailOutfit.lastWornDate || t('尚未穿着')}</strong>
              </div>
            </div>

            {detailOutfit.aggregatedMeta?.outfitPrompt && (
              <details className="mb-3 rounded-lg bg-[var(--bg-stone)]/60 px-3 py-2 text-xs text-[var(--ink-secondary)]">
                <summary className="cursor-pointer font-medium text-[var(--ink-primary)]">
                  {t('套装动态生成提示词（预览）')}
                </summary>
                <p className="mt-1.5 leading-relaxed">{detailOutfit.aggregatedMeta.outfitPrompt}</p>
              </details>
            )}

            <div className="sheet-section">
              <label className="sheet-label">{t('风格元数据与搭配笔记')}</label>
              <div className="chip-row-inline">
                {(detailOutfit.styleTags || []).map((tag) => (
                  <span key={tag} className="meta-tag-pill">
                    {tag}
                  </span>
                ))}
              </div>
              {detailOutfit.notes && <p className="meta-note-text">{detailOutfit.notes}</p>}
              {detailOutfit.tryOnMeta && (
                <p className="meta-note-text is-sub">
                  {t('试穿参数：{portrait} · {pose} · {quality} · Seed {seed}', {
                    portrait: detailOutfit.tryOnMeta.portrait,
                    pose: detailOutfit.tryOnMeta.pose,
                    quality: detailOutfit.tryOnMeta.quality,
                    seed: detailOutfit.tryOnMeta.seed,
                  })}
                </p>
              )}
            </div>

            <div className="sheet-section">
              <label className="sheet-label">
                {t('包含单品（{n} 件，点击查看档案）', {
                  n: detailOutfit.currentVersion?.members?.length ?? 0,
                })}
              </label>
              <div className="mini-slot-chips">
                {resolveOutfitItems(detailOutfit).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="slot-chip"
                    onClick={() => {
                      setDetailOutfit(null)
                      setDetailItem(g)
                    }}
                  >
                    <img src={getWardrobeItemImage(g)} alt={g.currentVersion.name} />
                    <span>{g.currentVersion.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="sheet-actions is-three">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  const target = detailOutfit
                  setEditorTarget({
                    isNew: false,
                    id: target.id,
                    name: target.name,
                    scene: target.scene || '日常通勤',
                    itemIds: resolveOutfitItems(target).map((i) => i.id),
                  })
                  setDetailOutfit(null)
                }}
              >
                {t('编辑槽位')}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  const target = detailOutfit
                  setDetailOutfit(null)
                  void handleLogOutfitToday(target)
                }}
              >
                {t('今日打卡')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                onClick={() => {
                  const target = detailOutfit
                  const ids = resolveOutfitItems(target).map((i) => i.id)
                  setDetailOutfit(null)
                  applySelection(ids, {
                    outfitId: target.id,
                    outfitVersionId: target.currentVersion.id,
                  })
                  void navigate({ to: '/compose' })
                  toast.success(t('已载入「{name}」至搭配台', { name: target.name }))
                }}
              >
                {t('去搭配台微调')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Custom Category Modal */}
      {newCatOpen && (
        <div className="sheet-backdrop" onClick={() => setNewCatOpen(false)}>
          <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('新增衣橱分类')}</h3>
                <p>{t('新增后将同步出现在衣橱侧轨与搭配台槽位托盘')}</p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setNewCatOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="detail-form">
              <input
                className="field-input"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder={t('输入分类名，如：围巾、内衣、家居、运动')}
                autoFocus
              />
              <div className="chip-row-inline">
                {['围巾', '腰带', '眼镜', '运动', '家居服'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="chip-btn sm"
                    onClick={() => setNewCatName(preset)}
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setNewCatOpen(false)}
              >
                {t('取消')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                onClick={() => void handleAddCategory()}
              >
                {t('确认添加')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Outfit Multi-Slot Editor */}
      {editorTarget && (
        <OutfitEditorSheet
          categories={categories}
          outfit={editorTarget}
          isNew={editorTarget.isNew}
          wardrobe={allActiveItems}
          onClose={() => setEditorTarget(null)}
          onSaved={() => {
            setEditorTarget(null)
            void queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
          }}
        />
      )}

      {/* Wardrobe Health Sheet */}
      {healthOpen && (
        <div className="sheet-backdrop" onClick={() => setHealthOpen(false)}>
          <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('衣橱健康度分析')}</h3>
                <p>{t('综合在柜单品覆盖度、穿着复用率与闲置占比')}</p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setHealthOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="health-summary-card">
              <div className="health-score-big">{healthSummary.score}</div>
              <div>
                <strong>
                  {healthSummary.score >= 80
                    ? t('结构均衡 · 高复用率')
                    : t('建议补充基础单品或激活闲置')}
                </strong>
                <p>
                  {t('单品 {items} 件 · 套装 {outfits} 套 · 超 90 天未穿 {idle} 件', {
                    items: healthSummary.activeCount,
                    outfits: healthSummary.outfitCount,
                    idle: healthSummary.idleCount,
                  })}
                </p>
              </div>
            </div>
            <div className="action-list-sheet">
              <button
                type="button"
                onClick={() => {
                  setActiveRail('全部')
                  setStatusFilter('idle')
                  setHealthOpen(false)
                }}
              >
                <Icon name="clock" size={17} />
                <span>{t('筛选 {n} 件闲置单品', { n: healthSummary.idleCount })}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveRail('套装')
                  setHealthOpen(false)
                }}
              >
                <Icon name="layers" size={17} />
                <span>{t('浏览衣橱套装资产 ({n})', { n: healthSummary.outfitCount })}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Garment Detail Sheet */}
      {detailItem && (
        <div className="sheet-backdrop" onClick={() => setDetailItem(null)}>
          <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('单品档案')}</h3>
                <p>
                  {detailItem.material || t('天然面料')} ·{' '}
                  {t('已穿 {n} 次', { n: detailItem.wearCount ?? 0 })}
                  {typeof detailItem.lastWornDays === 'number'
                    ? ` · ${t('上次 {n} 天前', { n: detailItem.lastWornDays })}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setDetailItem(null)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            {(detailItem.currentVersion.cutoutContentUrl || detailItem.currentVersion.standardizedContentUrl) && (
              <div className="dual-visual-switch">
                {detailItem.currentVersion.cutoutContentUrl && (
                  <button
                    type="button"
                    className={detailViewMode === 'cutout' ? 'is-active' : ''}
                    onClick={() => setDetailViewMode('cutout')}
                  >
                    {t('透明精抠')}
                  </button>
                )}
                {detailItem.currentVersion.standardizedContentUrl && (
                  <button
                    type="button"
                    className={detailViewMode === 'white' ? 'is-active' : ''}
                    onClick={() => setDetailViewMode('white')}
                  >
                    {t('标准白底')}
                  </button>
                )}
                <button
                  type="button"
                  className={detailViewMode === 'original' ? 'is-active' : ''}
                  onClick={() => setDetailViewMode('original')}
                >
                  {t('原图')}
                </button>
              </div>
            )}
            <div
              className="detail-hero-box"
              style={detailViewMode === 'white' ? { background: '#ffffff' } : undefined}
            >
              <img
                src={
                  detailViewMode === 'white' && detailItem.currentVersion.standardizedContentUrl
                    ? detailItem.currentVersion.standardizedContentUrl
                    : detailViewMode === 'original'
                      ? detailItem.currentVersion.assetContentUrl
                      : getWardrobeItemImage(detailItem)
                }
                alt={detailItem.currentVersion.name}
              />
            </div>
            <div className="mb-3 flex justify-end">
              <button
                type="button"
                className="chip-btn sm"
                disabled={standardizingItemId === detailItem.id}
                onClick={async () => {
                  const targetId = detailItem.id
                  try {
                    setStandardizingItemId(targetId)
                    const job = await startWardrobeItemStandardize(targetId)
                    if (stdTimerRef.current !== null) {
                      window.clearInterval(stdTimerRef.current)
                    }
                    stdTimerRef.current = window.setInterval(async () => {
                      try {
                        const latest = await getWardrobeStandardizeJob(job.jobId)
                        if (latest.status === 'done') {
                          if (stdTimerRef.current !== null) {
                            window.clearInterval(stdTimerRef.current)
                            stdTimerRef.current = null
                          }
                          setStandardizingItemId(null)
                          if (latest.item && detailItemIdRef.current === targetId) {
                            setDetailItem(latest.item)
                            setDetailViewMode('white')
                          }
                          await invalidateWardrobe()
                          toast.success(t('已生成标准白底图与精抠图'))
                        } else if (latest.status === 'failed') {
                          if (stdTimerRef.current !== null) {
                            window.clearInterval(stdTimerRef.current)
                            stdTimerRef.current = null
                          }
                          setStandardizingItemId(null)
                          toast.error(latest.error || t('优化白底标准图失败'))
                        }
                      } catch {
                        if (stdTimerRef.current !== null) {
                          window.clearInterval(stdTimerRef.current)
                          stdTimerRef.current = null
                        }
                        setStandardizingItemId(null)
                      }
                    }, 2000)
                  } catch (error) {
                    setStandardizingItemId(null)
                    toast.error(error instanceof Error ? error.message : t('启动白底优化失败'))
                  }
                }}
              >
                <Icon name="spark" size={12} />
                {standardizingItemId === detailItem.id
                  ? t('AI 拆件美化中…')
                  : t('AI 优化白底标准图')}
              </button>
            </div>
            <div className="detail-form">
              <div className="form-row">
                <label>{t('名称')}</label>
                <div className="flex gap-2">
                  <input
                    className="field-input"
                    value={detailNameDraft}
                    onChange={(e) => setDetailNameDraft(e.target.value)}
                    onBlur={() => void handleSaveNameBlur()}
                  />
                  {detailNameDraft.trim() !== detailItem.currentVersion.name && (
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      onClick={() => void handleSaveNameBlur()}
                    >
                      {t('保存')}
                    </button>
                  )}
                </div>
              </div>
              <div className="form-grid-2">
                <div className="form-row">
                  <label>{t('类目')}</label>
                  <select
                    className="field-select"
                    value={getWardrobeItemCategory(detailItem)}
                    onChange={(e) => void handlePatchDetail(detailItem, { category: e.target.value })}
                  >
                    {Array.from(new Set([...categories, getWardrobeItemCategory(detailItem)])).map(
                      (c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ),
                    )}
                  </select>
                </div>
                <div className="form-row">
                  <label>{t('适用季节')}</label>
                  <select
                    className="field-select"
                    value={detailItem.season || '四季'}
                    onChange={(e) =>
                      void handlePatchDetail(detailItem, {
                        season: e.target.value as WardrobeSeason,
                      })
                    }
                  >
                    {(['春秋', '夏季', '冬季', '四季'] as WardrobeSeason[]).map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-row">
                <label>{t('洗护状态')}</label>
                <div className="chip-row-inline">
                  {(['可穿', '在洗', '待熨'] as WardrobeWearStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      className={`chip-btn sm ${(detailItem.wearStatus || '可穿') === st ? 'is-active' : ''}`}
                      onClick={() => void handlePatchDetail(detailItem, { wearStatus: st })}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
              <div className="form-grid-2">
                <div className="form-row">
                  <label>{t('材质面料')}</label>
                  <input
                    className="field-input"
                    placeholder={t('如：纯棉、羊毛')}
                    value={detailMaterialDraft}
                    onChange={(e) => setDetailMaterialDraft(e.target.value)}
                    onBlur={() => {
                      if (detailMaterialDraft.trim() !== (detailItem.material ?? '')) {
                        void handlePatchDetail(detailItem, { material: detailMaterialDraft.trim() })
                      }
                    }}
                  />
                </div>
                <div className="form-row">
                  <label>{t('尺码')}</label>
                  <input
                    className="field-input"
                    placeholder={t('如：M / 42')}
                    value={detailSizeDraft}
                    onChange={(e) => setDetailSizeDraft(e.target.value)}
                    onBlur={() => {
                      if (detailSizeDraft.trim() !== (detailItem.size ?? '')) {
                        void handlePatchDetail(detailItem, { size: detailSizeDraft.trim() })
                      }
                    }}
                  />
                </div>
              </div>
              <div className="form-grid-2">
                <div className="form-row">
                  <label>{t('厚薄度')}</label>
                  <select
                    className="field-select"
                    value={detailAttrsDraft.thickness ?? '适中'}
                    onChange={(e) => {
                      const nextAttrs: GarmentAttributes = {
                        ...detailAttrsDraft,
                        thickness: e.target.value as GarmentThickness,
                      }
                      setDetailAttrsDraft(nextAttrs)
                      void handlePatchDetail(detailItem, { attributes: nextAttrs })
                    }}
                  >
                    {(['轻薄', '适中', '加厚'] as GarmentThickness[]).map((th) => (
                      <option key={th} value={th}>
                        {th}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-row">
                  <label>{t('版型')}</label>
                  <select
                    className="field-select"
                    value={detailAttrsDraft.fit ?? '合身'}
                    onChange={(e) => {
                      const nextAttrs: GarmentAttributes = {
                        ...detailAttrsDraft,
                        fit: e.target.value as GarmentFit,
                        zhPrompt: buildGarmentZhPrompt({
                          name: detailItem.currentVersion.name,
                          category: getWardrobeItemCategory(detailItem),
                          colorName: detailItem.colorName,
                          material: detailMaterialDraft.trim() || detailItem.material,
                          fit: e.target.value as GarmentFit,
                          sleeveOrLength: detailAttrsDraft.sleeveOrLength,
                        }),
                      }
                      setDetailAttrsDraft(nextAttrs)
                      void handlePatchDetail(detailItem, { attributes: nextAttrs })
                    }}
                  >
                    {(['修身', '合身', '宽松'] as GarmentFit[]).map((fit) => (
                      <option key={fit} value={fit}>
                        {fit}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-grid-2">
                <div className="form-row">
                  <label>{t('衣长/袖长')}</label>
                  <select
                    className="field-select"
                    value={detailAttrsDraft.sleeveOrLength ?? '常规'}
                    onChange={(e) => {
                      const nextAttrs: GarmentAttributes = {
                        ...detailAttrsDraft,
                        sleeveOrLength: e.target.value as GarmentLength,
                        zhPrompt: buildGarmentZhPrompt({
                          name: detailItem.currentVersion.name,
                          category: getWardrobeItemCategory(detailItem),
                          colorName: detailItem.colorName,
                          material: detailMaterialDraft.trim() || detailItem.material,
                          fit: detailAttrsDraft.fit,
                          sleeveOrLength: e.target.value as GarmentLength,
                        }),
                      }
                      setDetailAttrsDraft(nextAttrs)
                      void handlePatchDetail(detailItem, { attributes: nextAttrs })
                    }}
                  >
                    {(['无袖', '短款', '常规', '中长', '长款'] as GarmentLength[]).map((len) => (
                      <option key={len} value={len}>
                        {len}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-row">
                  <label>{t('正式度（1–5）')}</label>
                  <select
                    className="field-select"
                    value={String(detailAttrsDraft.formality ?? 3)}
                    onChange={(e) => {
                      const nextAttrs: GarmentAttributes = {
                        ...detailAttrsDraft,
                        formality: Number(e.target.value),
                      }
                      setDetailAttrsDraft(nextAttrs)
                      void handlePatchDetail(detailItem, { attributes: nextAttrs })
                    }}
                  >
                    {[
                      { v: 1, label: t('1 · 居家休闲') },
                      { v: 2, label: t('2 · 街头随性') },
                      { v: 3, label: t('3 · 日常通勤') },
                      { v: 4, label: t('4 · 商务得体') },
                      { v: 5, label: t('5 · 隆重正装') },
                    ].map((opt) => (
                      <option key={opt.v} value={String(opt.v)}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-grid-2">
                <div className="form-row">
                  <label>{t('适温下限 (°C)')}</label>
                  <input
                    className="field-input"
                    type="number"
                    value={detailAttrsDraft.tempMin ?? 12}
                    onChange={(e) =>
                      setDetailAttrsDraft((prev) => ({
                        ...prev,
                        tempMin: Number(e.target.value),
                      }))
                    }
                    onBlur={() => void handlePatchDetail(detailItem, { attributes: detailAttrsDraft })}
                  />
                </div>
                <div className="form-row">
                  <label>{t('适温上限 (°C)')}</label>
                  <input
                    className="field-input"
                    type="number"
                    value={detailAttrsDraft.tempMax ?? 26}
                    onChange={(e) =>
                      setDetailAttrsDraft((prev) => ({
                        ...prev,
                        tempMax: Number(e.target.value),
                      }))
                    }
                    onBlur={() => void handlePatchDetail(detailItem, { attributes: detailAttrsDraft })}
                  />
                </div>
              </div>
              <div className="form-row">
                <label>{t('天气属性标签')}</label>
                <div className="chip-row-inline">
                  {(['防风', '防水', '透气', '怕雨'] as GarmentWeatherFlag[]).map((flag) => {
                    const currentFlags = detailAttrsDraft.weatherFlags ?? []
                    const active = currentFlags.includes(flag)
                    return (
                      <button
                        key={flag}
                        type="button"
                        className={`chip-btn sm ${active ? 'is-active' : ''}`}
                        onClick={() => {
                          const nextFlags = active
                            ? currentFlags.filter((f) => f !== flag)
                            : [...currentFlags, flag]
                          const nextAttrs: GarmentAttributes = {
                            ...detailAttrsDraft,
                            weatherFlags: nextFlags,
                          }
                          setDetailAttrsDraft(nextAttrs)
                          void handlePatchDetail(detailItem, { attributes: nextAttrs })
                        }}
                      >
                        {flag}
                      </button>
                    )
                  })}
                </div>
              </div>
              <details className="rounded-lg bg-[var(--bg-stone)]/60 px-3 py-2 text-xs text-[var(--ink-secondary)]">
                <summary className="cursor-pointer font-medium text-[var(--ink-primary)]">
                  {t('单品生成提示词与英文 Meta')}
                </summary>
                <p className="mt-1.5">
                  <strong>ZH:</strong>{' '}
                  {detailAttrsDraft.zhPrompt ||
                    buildGarmentZhPrompt({
                      name: detailItem.currentVersion.name,
                      category: getWardrobeItemCategory(detailItem),
                      colorName: detailItem.colorName,
                      material: detailMaterialDraft.trim() || detailItem.material,
                      fit: detailAttrsDraft.fit,
                      sleeveOrLength: detailAttrsDraft.sleeveOrLength,
                    })}
                </p>
                {detailAttrsDraft.enPrompt && (
                  <p className="mt-1">
                    <strong>EN:</strong> {detailAttrsDraft.enPrompt}
                  </p>
                )}
              </details>
            </div>
            <div className="sheet-actions is-three">
              <button
                type="button"
                className="btn-ghost"
                onClick={async () => {
                  const archived = isItemArchived(detailItem)
                  try {
                    if (archived) {
                      await restoreWardrobeItem(detailItem.id)
                      toast.success(t('已恢复至在柜衣橱'))
                    } else {
                      await archiveWardrobeItem(detailItem.id)
                      toast.success(t('已换季归档'))
                    }
                    await invalidateWardrobe()
                    setDetailItem(null)
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : t('更新单品失败'))
                  }
                }}
              >
                <Icon name="archive" size={15} />
                {isItemArchived(detailItem) ? t('恢复') : t('归档')}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={async () => {
                  try {
                    const updated = await wearWardrobeItem(detailItem.id)
                    setDetailItem(updated)
                    await invalidateWardrobe()
                    toast.success(t('已记录穿着 +1'))
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : t('更新单品失败'))
                  }
                }}
              >
                {t('穿 +1')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                onClick={() => {
                  toggleItemInOutfit(detailItem)
                  setDetailItem(null)
                }}
              >
                {selectedIds.includes(detailItem.id) ? t('移出搭配台') : t('加入搭配台')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Smart Import Sheet */}
      <SmartImportSheet
        open={importOpen}
        categories={categories}
        defaultCategory={activeRail}
        onClose={() => setImportOpen(false)}
      />
    </section>
  )
}
