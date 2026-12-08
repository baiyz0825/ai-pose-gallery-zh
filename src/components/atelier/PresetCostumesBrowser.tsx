import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FilterIcon,
  HeartIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { referencesQuery, toggleReferenceFavorite } from '@/api/atelier'
import { costumesQuery, isNsfwCostume, isNsfwCostumeCategory } from '@/api/gallery'
import { Icon } from '@/components/atelier/Icons'
import { ZoomViewport } from '@/components/common/ZoomViewport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { costumeName, localSearchText, t, term } from '@/i18n'
import { CHARADB_NOTICE_URL } from '@/lib/charadb'
import {
  COSTUME_SOURCES,
  costumeSourceId,
  selectCostumeView,
  SHISEI_SOURCE_URLS,
} from '@/lib/costumeSources'
import { referenceImageUrl } from '@/lib/recipeImages'
import type { ActivePresetCostume } from '@/lib/tryOnHelpers'
import { cn } from '@/lib/utils'
import { useAtelier } from '@/store/atelierStore'
import { useStudio } from '@/store/studioStore'
import type { CostumeItem } from '@/types/gallery'

function toActivePreset(item: CostumeItem): ActivePresetCostume {
  return {
    refKey: `builtin:${item.id}`,
    id: item.id,
    title: costumeName(item),
    category: item.分类,
    imageUrl: item.原图 || item.预览图 || item.缩略图,
    thumbUrl: item.缩略图,
    prompt: item.关键词,
    tags: item.标签,
  }
}

export function PresetCostumesBrowser({
  searchQuery = '',
  onCountChange,
}: {
  searchQuery?: string
  onCountChange?: (counts: { totalMatched: number; shownFiltered: number }) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: costumes = [], isLoading } = useQuery(costumesQuery)
  const { safeMode } = useStudio()
  const { favoriteRefKeys, applyPresetCostume, requestTryOn } = useAtelier()

  const [scope, setScope] = useState<'all' | 'fav'>('all')
  const [kind, setKind] = useState<'全部' | '现实' | '二次元'>('全部')
  const [source, setSource] = useState('all')
  const [category, setCategory] = useState('')
  const [tag, setTag] = useState('all')
  const [localQuery, setLocalQuery] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [shown, setShown] = useState(48)
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  const [view, setView] = useState({ itemId: '', id: 'front' })
  const failedSetRef = useRef<Set<string>>(new Set())
  const [, setFailedVersion] = useState(0)

  const activeCategory = safeMode && category && isNsfwCostumeCategory(category) ? '' : category

  const baseCostumes = useMemo(
    () =>
      costumes.filter(
        (x) =>
          (source === 'all' || costumeSourceId(x) === source) &&
          (kind === '全部' || (x.一级分类 || '现实') === kind) &&
          (!safeMode || !isNsfwCostume(x)),
      ),
    [costumes, safeMode, kind, source],
  )

  const categories = useMemo(() => [...new Set(baseCostumes.map((x) => x.分类))], [baseCostumes])

  const allTags = useMemo(() => {
    const subset = baseCostumes.filter((x) => !activeCategory || x.分类 === activeCategory)
    return [...new Set(subset.flatMap((x) => x.标签 || []))]
  }, [baseCostumes, activeCategory])

  const activeTag =
    tag === 'all' ||
    baseCostumes.some((x) => (!activeCategory || x.分类 === activeCategory) && x.标签.includes(tag))
      ? tag
      : 'all'

  const combinedQuery = (searchQuery || localQuery).trim().toLowerCase()

  const queryMatchedBase = useMemo(() => {
    return baseCostumes.filter((item) => {
      if (scope === 'fav' && !favoriteRefKeys.includes(`builtin:${item.id}`)) return false
      if (activeTag !== 'all' && !(item.标签 || []).includes(activeTag)) return false
      if (
        combinedQuery &&
        !`${item.检索} ${item.id} ${localSearchText([costumeName(item), item.分类, ...(item.标签 || [])])}`
          .toLowerCase()
          .includes(combinedQuery)
      ) {
        return false
      }
      return true
    })
  }, [baseCostumes, scope, favoriteRefKeys, activeTag, combinedQuery])

  const filtered = useMemo(() => {
    if (!activeCategory) return queryMatchedBase
    return queryMatchedBase.filter((item) => item.分类 === activeCategory)
  }, [queryMatchedBase, activeCategory])

  useEffect(() => {
    onCountChange?.({
      totalMatched: queryMatchedBase.length,
      shownFiltered: filtered.length,
    })
  }, [onCountChange, queryMatchedBase.length, filtered.length])

  const viewedItem = viewerIndex !== null ? filtered[viewerIndex] : null
  const currentItem = viewedItem
    ? selectCostumeView(viewedItem, view.itemId === viewedItem.id ? view.id : 'front')
    : null

  useEffect(() => {
    if (viewerIndex === null || !filtered.length) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setViewerIndex((viewerIndex + 1) % filtered.length)
      } else if (e.key === 'ArrowLeft') {
        setViewerIndex((viewerIndex - 1 + filtered.length) % filtered.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewerIndex, filtered.length])

  const handleToggleFav = async (item: CostumeItem) => {
    const refKey = `builtin:${item.id}`
    try {
      await toggleReferenceFavorite(refKey, 'costumes')
      await queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('收藏操作失败'))
    }
  }

  const handleApplyToCompose = (item: CostumeItem) => {
    const preset = toActivePreset(item)
    applyPresetCostume(preset)
    setViewerIndex(null)
    void navigate({ to: '/compose' })
    toast.success(t('已套用预置套装「{name}」至搭配台', { name: preset.title }))
  }

  const handleTryOnPreset = (item: CostumeItem) => {
    const preset = toActivePreset(item)
    applyPresetCostume(preset)
    setViewerIndex(null)
    requestTryOn({ presetCostume: preset })
  }

  const activeExtraFilterCount =
    (source !== 'all' ? 1 : 0) + (activeTag !== 'all' ? 1 : 0)

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, idx) => (
          <Skeleton key={idx} className="aspect-2/3 rounded-2xl" />
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Compact Row 1: Scope + Kind + Filter button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: t('全部') },
              { id: 'fav', label: t('已收藏') },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              className={`chip-btn sm ${scope === s.id ? 'is-active' : ''}`}
              onClick={() => {
                setScope(s.id)
                setShown(48)
              }}
            >
              {s.label}
            </button>
          ))}
          <span className="mx-0.5 text-[var(--border-strong)]">|</span>
          {(['全部', '现实', '二次元'] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={`chip-btn sm ${kind === k ? 'is-active' : ''}`}
              onClick={() => {
                setKind(k)
                setCategory('')
                setTag('all')
                setShown(48)
              }}
            >
              {k === '全部' ? t('不限风格') : term(k)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`chip-btn sm ${filtersOpen || activeExtraFilterCount > 0 ? 'is-active' : ''}`}
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <FilterIcon className="size-3" />
          {t('筛选')}
          {activeExtraFilterCount > 0 && ` (${activeExtraFilterCount})`}
        </button>
      </div>

      {/* Collapsible Filter Tray */}
      {filtersOpen && (
        <div className="gallery-filter-tray space-y-2.5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_180px_160px_auto]">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--ink-tertiary)]" />
              <Input
                value={localQuery}
                onChange={(e) => {
                  setLocalQuery(e.target.value)
                  setShown(48)
                }}
                placeholder={t('搜款式、色系或关键词…')}
                className="h-8 bg-background pl-8 text-xs"
              />
            </div>

            <Select
              value={source}
              onValueChange={(value) => {
                setSource(value)
                setCategory('')
                setTag('all')
                setShown(48)
              }}
            >
              <SelectTrigger aria-label={t('服装来源')} className="h-8 text-xs">
                <SelectValue placeholder={t('全部来源')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部来源')}</SelectItem>
                {COSTUME_SOURCES.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {t(entry.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={activeTag}
              onValueChange={(value) => {
                setTag(value)
                setShown(48)
              }}
            >
              <SelectTrigger aria-label={t('标签')} className="h-8 text-xs">
                <SelectValue placeholder={t('全部标签')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部标签')}</SelectItem>
                {allTags.slice(0, 60).map((tg) => (
                  <SelectItem key={tg} value={tg}>
                    {term(tg)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => {
                setScope('all')
                setKind('全部')
                setSource('all')
                setCategory('')
                setTag('all')
                setLocalQuery('')
                setShown(48)
              }}
            >
              <RotateCcwIcon className="size-3" />
              {t('重置')}
            </Button>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--ink-tertiary)]">
            {COSTUME_SOURCES.filter(
              (entry) =>
                (source === 'all' || source === entry.id) &&
                (kind === '全部' ||
                  (['gia-anime', 'charadb'].includes(entry.id) ? '二次元' : '现实') === kind),
            ).map((entry) => (
              <span key={entry.id}>
                <a href={entry.url} target="_blank" rel="noopener noreferrer" className="underline">
                  {t(entry.label)}
                </a>
                {t('：')}
                {t(entry.notice)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Horizontal Category Pills */}
      <div className="catalog-filter-row">
        <button
          type="button"
          className={`chip-btn sm ${activeCategory === '' ? 'is-active' : ''}`}
          onClick={() => {
            setCategory('')
            setTag('all')
            setShown(48)
          }}
        >
          {t('全部穿搭')} ({queryMatchedBase.length})
        </button>
        {categories.map((c) => {
          const cnt = queryMatchedBase.filter((x) => x.分类 === c).length
          if (cnt === 0 && activeCategory !== c && (combinedQuery || scope === 'fav' || activeTag !== 'all')) {
            return null
          }
          return (
            <button
              key={c}
              type="button"
              className={`chip-btn sm ${activeCategory === c ? 'is-active' : ''}`}
              onClick={() => {
                setCategory(c)
                setTag('all')
                setShown(48)
              }}
            >
              {term(c)} ({cnt})
            </button>
          )
        })}
      </div>

      {/* Unified Preset Grid */}
      {filtered.length === 0 ? (
        <div className="empty-catalog">
          <Icon name="layers" size={26} />
          <strong>{t('未找到匹配的预置套装')}</strong>
          <p>{t('试试清空筛选条件，或切到「我的自组套装」查看个人搭配')}</p>
        </div>
      ) : (
        <div className="catalog-grid">
          {filtered.slice(0, shown).map((rawItem, idx) => {
            const item = selectCostumeView(rawItem, 'front')
            const isFav = favoriteRefKeys.includes(`builtin:${item.id}`)
            const isFailed = failedSetRef.current.has(item.id)
            return (
              <article
                key={item.id}
                className="catalog-card"
                onClick={() => setViewerIndex(idx)}
              >
                <div className="catalog-card-stage is-tight">
                  {!isFailed ? (
                    <img
                      src={referenceImageUrl(item.缩略图)}
                      alt={costumeName(item)}
                      loading="lazy"
                      onError={() => {
                        failedSetRef.current.add(item.id)
                        setFailedVersion((v) => v + 1)
                      }}
                    />
                  ) : (
                    <span className="text-xs text-[var(--ink-tertiary)]">{t('图片加载失败')}</span>
                  )}
                  <span className="catalog-status-tag">{t('系统预置')}</span>
                  <button
                    type="button"
                    className={`catalog-heart ${isFav ? 'is-fav' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleToggleFav(item)
                    }}
                    aria-label={t('收藏')}
                  >
                    <Icon name="heart" size={14} filled={isFav} />
                  </button>
                  <button
                    type="button"
                    className="preset-apply-float"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleApplyToCompose(item)
                    }}
                  >
                    {t('套用')}
                  </button>
                </div>
                <div className="catalog-card-foot">
                  <strong>{costumeName(item)}</strong>
                  <span>
                    {term(item.分类)} · {item.id}
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {shown < filtered.length && (
        <div className="flex justify-center pt-2">
          <Button variant="outline" size="sm" onClick={() => setShown((s) => s + 48)}>
            {t('加载更多（剩余 {n} 套）', { n: filtered.length - shown })}
          </Button>
        </div>
      )}

      {/* High-Res Detail Preview Dialog */}
      <Dialog open={viewerIndex !== null} onOpenChange={(o) => !o && setViewerIndex(null)}>
        <DialogContent className="max-h-[92dvh] w-[94vw] max-w-4xl overflow-y-auto overscroll-contain p-0 sm:max-w-4xl">
          {currentItem &&
            viewerIndex !== null &&
            (() => {
              const isFav = favoriteRefKeys.includes(`builtin:${currentItem.id}`)
              return (
                <div className="grid md:grid-cols-[1fr_320px]">
                  <div className="relative flex min-h-[240px] items-center justify-center bg-muted/60 p-3 md:min-h-[380px] md:p-4">
                    <ZoomViewport
                      imageUrl={referenceImageUrl(currentItem.预览图 || currentItem.原图)}
                      alt={costumeName(currentItem)}
                      className="min-h-0 h-[40dvh] md:h-[58dvh]"
                    />
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={t('上一张图片')}
                      className="absolute top-1/2 left-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                      onClick={() =>
                        setViewerIndex((viewerIndex - 1 + filtered.length) % filtered.length)
                      }
                    >
                      <ChevronLeftIcon className="size-4" />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={t('下一张图片')}
                      className="absolute top-1/2 right-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                      onClick={() => setViewerIndex((viewerIndex + 1) % filtered.length)}
                    >
                      <ChevronRightIcon className="size-4" />
                    </Button>
                  </div>

                  <div className="flex flex-col justify-between gap-4 border-t p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:border-t-0 md:border-l">
                    <div className="space-y-4">
                      <DialogHeader>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge>{t('系统预置')}</Badge>
                          <Badge variant="secondary">{term(currentItem.分类)}</Badge>
                          <Badge variant="outline">{currentItem.id}</Badge>
                        </div>
                        <DialogTitle className="mt-2 text-base leading-snug">
                          {costumeName(currentItem)}
                        </DialogTitle>
                        <p className="text-xs text-muted-foreground">
                          {t('来源：')}
                          {t(currentItem.来源 || 'ギア（@giaaibusi）')}
                        </p>
                        {currentItem.source === 'shisei' && (
                          <div className="space-y-2 text-xs text-muted-foreground">
                            <p>{t('Shisei / wquguru · CC0 · AI 生成服装参考，并非专业复原。')}</p>
                            <div className="flex flex-wrap gap-x-3 gap-y-2">
                              <a
                                className="underline"
                                href={SHISEI_SOURCE_URLS.repository}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {t('原仓库')}
                              </a>
                              <a
                                className="underline"
                                href={SHISEI_SOURCE_URLS.catalog}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {t('条目目录（{id}，固定版本）', {
                                  id: currentItem.id.replace('shisei-', ''),
                                })}
                              </a>
                              <a
                                className="underline"
                                href={SHISEI_SOURCE_URLS.license}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {t('图片许可证（CC0）')}
                              </a>
                            </div>
                          </div>
                        )}
                        {currentItem.source === 'charadb' && (
                          <a
                            className="text-xs underline"
                            href={CHARADB_NOTICE_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('图片仅作参考，禁止真人、未成年人及再分发；查看原作者条件')}
                          </a>
                        )}
                      </DialogHeader>

                      {currentItem.views && (
                        <div className="flex flex-wrap gap-2" aria-label={t('服装视角')}>
                          {currentItem.views.map((entry) => (
                            <Button
                              key={entry.id}
                              variant={currentItem.selectedView === entry.id ? 'default' : 'outline'}
                              aria-pressed={currentItem.selectedView === entry.id}
                              onClick={() => setView({ itemId: currentItem.id, id: entry.id })}
                            >
                              {term(entry.label)}
                            </Button>
                          ))}
                        </div>
                      )}

                      <div>
                        <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                          {t('中文单品与色彩标签')}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(currentItem.标签 || []).map((tg) => (
                            <Badge key={tg} variant="secondary" className="text-xs">
                              {term(tg)}
                            </Badge>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-muted-foreground">
                          <span>{t('英文 Prompt 词条')}</span>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(currentItem.关键词)
                              toast.success(t('已复制英文服装 Prompt'))
                            }}
                            className="flex items-center gap-1 text-primary hover:underline"
                          >
                            <CopyIcon className="size-3" />
                            {t('复制')}
                          </button>
                        </div>
                        <div className="rounded-xl bg-muted p-2.5 font-mono text-xs leading-relaxed">
                          {currentItem.关键词}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Button onClick={() => handleApplyToCompose(currentItem)}>
                        {t('套用到搭配台')}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => handleTryOnPreset(currentItem)}
                      >
                        <SparklesIcon className="size-4" />
                        {t('直接 AI 试穿')}
                      </Button>
                      <Button
                        variant={isFav ? 'default' : 'outline'}
                        onClick={() => void handleToggleFav(currentItem)}
                      >
                        <HeartIcon className={cn('size-4', isFav && 'fill-current')} />
                        {isFav ? t('已收藏') : t('收藏')}
                      </Button>
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={referenceImageUrl(currentItem.原图)}
                            download={
                              ['charadb', 'gia-anime'].includes(currentItem.source || '')
                                ? undefined
                                : `${currentItem.id}.webp`
                            }
                            target={
                              ['charadb', 'gia-anime'].includes(currentItem.source || '')
                                ? '_blank'
                                : undefined
                            }
                            rel="noopener noreferrer"
                          >
                            <DownloadIcon className="size-3.5" />
                            {['charadb', 'gia-anime'].includes(currentItem.source || '')
                              ? t('前往来源原图')
                              : t('下载高清原图')}
                          </a>
                        </Button>
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={
                              currentItem.source === 'shisei'
                                ? referenceImageUrl(currentItem.原图)
                                : currentItem.来源地址 || referenceImageUrl(currentItem.原图)
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <ExternalLinkIcon className="size-3.5" />
                            {['charadb', 'gia-anime'].includes(currentItem.source || '')
                              ? t('原作者站点')
                              : t('新窗口原图')}
                          </a>
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })()}
        </DialogContent>
      </Dialog>
    </div>
  )
}
