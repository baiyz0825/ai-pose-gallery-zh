import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  HeartIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/notifications'
import { referencesQuery, toggleReferenceFavorite } from '@/api/atelier'
import { ANGLES, isNsfwPose, isNsfwPoseSystem, posesQuery } from '@/api/gallery'
import { GallerySubheader } from '@/components/atelier/GallerySubheader'
import { Icon } from '@/components/atelier/Icons'
import { EmptyState } from '@/components/common/EmptyState'
import { ZoomViewport } from '@/components/common/ZoomViewport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { localSearchText, poseName, t, term } from '@/i18n'
import { poseImagePath, poseThumbPath, referenceImageUrl } from '@/lib/recipeImages'
import { cn } from '@/lib/utils'
import { useAtelier } from '@/store/atelierStore'
import { useStudio } from '@/store/studioStore'
import type { PoseGroup, PoseItem } from '@/types/gallery'

export const Route = createFileRoute('/poses')({
  staticData: { title: '动作姿势库' },
  loader: ({ context }) => context.queryClient.ensureQueryData(posesQuery),
  pendingComponent: () => <Skeleton className="h-[540px] rounded-[22px]" />,
  component: PosesPage,
})

function PosesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data } = useSuspenseQuery(posesQuery)
  const { recipe, togglePose, safeMode, requestUnlockNsfw, poseDepthMode, setPoseDepthMode } =
    useStudio()
  const { favoriteRefKeys, settings, updateAtelierSettings, setOverridePoseRefKey } = useAtelier()

  const [poseGuide, setPoseGuide] = useState(false)
  const [line, setLine] = useState('')
  const [category, setCategory] = useState('all')
  const [angle, setAngle] = useState('')
  const [viewMode, setViewMode] = useState<'group' | 'single'>('group')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(60)
  const [hoverAngles, setHoverAngles] = useState<Record<string, string>>({})
  const [viewer, setViewer] = useState<{ groupIndex: number; item: PoseItem } | null>(null)

  const activeLine = safeMode && line && isNsfwPoseSystem(line) ? '' : line

  const baseItems = useMemo(
    () => (safeMode ? data.items.filter((x) => !isNsfwPose(x)) : data.items),
    [data.items, safeMode],
  )
  const baseGroups = useMemo(
    () => (safeMode ? data.groups.filter((g) => !isNsfwPose(g)) : data.groups),
    [data.groups, safeMode],
  )
  const visibleLines = useMemo(
    () => (safeMode ? data.lines.filter((l) => !isNsfwPoseSystem(l)) : data.lines),
    [data.lines, safeMode],
  )
  const hiddenNsfwCount = data.items.length - baseItems.length

  const categories = useMemo(() => {
    const filtered = baseItems.filter((x) => !activeLine || x.体系 === activeLine)
    return [...new Set(filtered.map((x) => x.分类).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    )
  }, [baseItems, activeLine])

  const q = query.trim().toLowerCase()

  const filteredGroups = useMemo(() => {
    return baseGroups.filter((g) => {
      if (activeLine && g.system !== activeLine) return false
      if (category !== 'all' && g.category !== category) return false
      return g.items.some((it) => {
        if (angle && it.角度 !== angle) return false
        if (
          q &&
          !`${it.姿势名称} ${it.id} ${it.分类} ${it.姿势编号} ${it.体系} ${localSearchText([poseName(it), it.分类, it.体系])}`
            .toLowerCase()
            .includes(q)
        )
          return false
        return true
      })
    })
  }, [baseGroups, activeLine, category, angle, q])

  const filteredSingles = useMemo(() => {
    return baseItems.filter((it) => {
      if (activeLine && it.体系 !== activeLine) return false
      if (category !== 'all' && it.分类 !== category) return false
      if (angle && it.角度 !== angle) return false
      if (
        q &&
        !`${it.姿势名称} ${it.id} ${it.分类} ${it.姿势编号} ${it.体系} ${localSearchText([poseName(it), it.分类, it.体系])}`
          .toLowerCase()
          .includes(q)
      )
        return false
      return true
    })
  }, [baseItems, activeLine, category, angle, q])

  const resetFilters = () => {
    setLine('')
    setCategory('all')
    setAngle('')
    setQuery('')
    setShown(60)
  }

  useEffect(() => {
    if (!viewer) return
    const onKey = (e: KeyboardEvent) => {
      const grp = filteredGroups[viewer.groupIndex]
      if (!grp) return
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const dir = e.key === 'ArrowRight' ? 1 : -1
        const idx = grp.order.findIndex((x) => x.id === viewer.item.id)
        const nextItem = grp.order[(idx + dir + grp.order.length) % grp.order.length]
        if (nextItem) setViewer({ groupIndex: viewer.groupIndex, item: nextItem })
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const dir = e.key === 'ArrowDown' ? 1 : -1
        const nextIdx = viewer.groupIndex + dir
        if (nextIdx >= 0 && nextIdx < filteredGroups.length) {
          const nextGrp = filteredGroups[nextIdx]
          const nextItem = nextGrp.angles[viewer.item.角度] || nextGrp.order[0]
          setViewer({ groupIndex: nextIdx, item: nextItem })
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewer, filteredGroups])

  const getActiveGroupItem = (group: PoseGroup): PoseItem => {
    const overrideAngle = hoverAngles[group.key]
    if (overrideAngle && group.angles[overrideAngle]) return group.angles[overrideAngle]
    if (angle && group.angles[angle]) return group.angles[angle]
    return group.order[0]
  }

  const handleSetDefaultPose = async (item: PoseItem) => {
    const refKey = `builtin:${item.id}`
    try {
      await updateAtelierSettings({ defaultPoseRef: refKey })
      toast.success(t('已设「{name}」为试穿默认', { name: poseName(item) }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('设置默认失败'))
    }
  }

  const handleUsePoseInTryOn = (item: PoseItem) => {
    setOverridePoseRefKey(`builtin:${item.id}`)
    togglePose(item)
    void navigate({ to: '/studio' })
    toast.success(t('已带入「{name}」至 AI 试穿', { name: poseName(item) }))
  }

  const handleToggleFav = async (item: PoseItem) => {
    const refKey = `builtin:${item.id}`
    try {
      await toggleReferenceFavorite(refKey, 'poses')
      await queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('收藏操作失败'))
    }
  }

  const totalCount = viewMode === 'group' ? filteredGroups.length : filteredSingles.length

  return (
    <GallerySubheader
      kind="poses"
      leftSlot={
        <button
          type="button"
          className={`topbar-icon-btn ${poseGuide ? 'is-active' : ''}`}
          onClick={() => setPoseGuide((v) => !v)}
          title={t('切换姿势参考线')}
        >
          <Icon name="sliders" size={18} />
        </button>
      }
    >
      {/* White-model / Depth + Group / Single toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="eyebrow">
          {t('内置动作姿势库 ({n})', { n: baseItems.length })}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-border/70 bg-muted p-0.5">
            <button
              type="button"
              onClick={() => setPoseDepthMode(false)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition',
                !poseDepthMode
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('素体白模')}
            </button>
            <button
              type="button"
              onClick={() => setPoseDepthMode(true)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition',
                poseDepthMode
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t('深度图 (Depth)')}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant={viewMode === 'group' ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setViewMode('group')
                setShown(60)
              }}
            >
              {t('分组')}
            </Button>
            <Button
              variant={viewMode === 'single' ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setViewMode('single')
                setShown(96)
              }}
            >
              {t('单张')}
            </Button>
          </div>
        </div>
      </div>

      {/* System Pills */}
      <div className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:pb-0">
        <button
          type="button"
          onClick={() => {
            setLine('')
            setCategory('all')
            setShown(60)
          }}
          className={cn(
            'shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
            activeLine === ''
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:text-foreground',
          )}
        >
          {t('全部')} ({baseItems.length})
        </button>
        {visibleLines.map((l) => {
          const cnt = data.items.filter((x) => x.体系 === l).length
          const isNsfw = isNsfwPoseSystem(l)
          return (
            <button
              key={l}
              type="button"
              onClick={() => {
                setLine(l)
                setCategory('all')
                setShown(60)
              }}
              className={cn(
                'shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
                activeLine === l
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              {term(l)} ({cnt})
              {isNsfw ? ' · 18+' : ''}
            </button>
          )
        })}
        {safeMode && hiddenNsfwCount > 0 && (
          <button
            type="button"
            onClick={() =>
              requestUnlockNsfw(() => {
                setLine('全身单人・性感系')
                setCategory('all')
                setShown(60)
              })
            }
            className="shrink-0 rounded-full border border-dashed border-rose-500/40 bg-rose-500/5 px-3.5 py-1.5 text-sm font-medium text-rose-600 transition-colors hover:bg-rose-500/10"
          >
            🔒 {t('解锁 18+ 性感/双人系')} ({hiddenNsfwCount})
          </button>
        )}
      </div>

      {/* Search & Filter */}
      <div className="grid gap-3 rounded-[22px] bg-muted p-4 @xl/main:grid-cols-2 @4xl/main:grid-cols-[minmax(0,1fr)_200px_minmax(0,auto)_auto]">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setShown(60)
            }}
            placeholder={t('搜索姿势名称、编号 (如 P001)、分类或 ID…')}
            className="bg-background pl-9"
          />
        </div>

        <Select
          value={category}
          onValueChange={(v) => {
            setCategory(v)
            setShown(60)
          }}
        >
          <SelectTrigger className="w-full bg-background">
            <SelectValue placeholder={t('动作分类')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('全部动作分类')}</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>
                {term(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-background p-1">
          {['', ...ANGLES].map((a) => (
            <button
              key={a || 'all'}
              type="button"
              onClick={() => {
                setAngle(a)
                setShown(60)
              }}
              className={cn(
                'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition',
                angle === a
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {a ? term(a) : t('全部视角')}
            </button>
          ))}
        </div>

        <Button variant="ghost" size="sm" onClick={resetFilters} className="h-9">
          <RotateCcwIcon className="size-3.5" />
          {t('重置')}
        </Button>
      </div>

      {/* Grid */}
      {totalCount === 0 ? (
        <EmptyState
          title={t('没有找到匹配的姿势')}
          description={t('试试更换搜索词或重置筛选条件')}
        />
      ) : viewMode === 'group' ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filteredGroups.slice(0, shown).map((group, gIdx) => {
            const item = getActiveGroupItem(group)
            const picked = recipe.pose?.id === item.id
            const refKey = `builtin:${item.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={group.key}
                className="group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md"
              >
                <div
                  onClick={() => setViewer({ groupIndex: gIdx, item })}
                  className="relative aspect-3/4 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
                >
                  <img
                    src={referenceImageUrl(poseThumbPath(item, poseDepthMode))}
                    alt={`${poseName(group)} · ${term(item.角度)}`}
                    loading="lazy"
                    className={cn(
                      'h-full w-full object-cover transition duration-300 group-hover:scale-105',
                      poseGuide && 'brightness-75 saturate-75',
                    )}
                  />
                  {poseGuide && (
                    <svg className="pose-guide-overlay" viewBox="0 0 120 180" fill="none">
                      <circle cx="60" cy="28" r="10" stroke="currentColor" strokeWidth="1.5" />
                      <path
                        d="M60 38v48M36 56l24-8 24 8M60 86l-14 58M60 86l14 58"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeDasharray="4 3"
                      />
                    </svg>
                  )}
                  <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                    <span className="rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {isDefault ? t('试穿默认') : group.number}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(item)
                      }}
                      className={cn(
                        'grid size-7 place-items-center rounded-full bg-white/90 shadow-xs transition',
                        isFav ? 'text-rose-600' : 'text-zinc-500',
                      )}
                      aria-label={t('收藏')}
                    >
                      <HeartIcon className={cn('size-3.5', isFav && 'fill-current')} />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleUsePoseInTryOn(item)
                    }}
                    className={cn(
                      'absolute bottom-2 left-2 flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white shadow transition',
                      picked ? 'bg-emerald-600' : 'bg-black/75 hover:bg-primary',
                    )}
                  >
                    {picked ? <CheckIcon className="size-3" /> : <SparklesIcon className="size-3" />}
                    {t('去试穿')}
                  </button>
                </div>

                <div className="px-1.5 pt-2.5 pb-1.5">
                  <div className="line-clamp-2 min-h-[36px] text-xs leading-snug font-semibold">
                    {poseName(group)}
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                    <span className="truncate">{term(group.system)}</span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPose(item)}
                      className={cn(
                        'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium transition',
                        isDefault
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background text-foreground hover:bg-primary/10',
                      )}
                    >
                      {isDefault ? t('当前默认') : t('设为默认')}
                    </button>
                  </div>
                </div>

                {/* 5 Angle Thumbnails */}
                <div className="mt-auto grid grid-cols-5 gap-1 pt-1">
                  {ANGLES.map((ang) => {
                    const angItem = group.angles[ang]
                    if (!angItem) return <div key={ang} />
                    const isCurrent = angItem.id === item.id
                    return (
                      <button
                        key={ang}
                        type="button"
                        onMouseEnter={() => setHoverAngles((prev) => ({ ...prev, [group.key]: ang }))}
                        onClick={() => setHoverAngles((prev) => ({ ...prev, [group.key]: ang }))}
                        className={cn(
                          'overflow-hidden rounded-lg border p-0.5 transition',
                          isCurrent
                            ? 'border-primary bg-background'
                            : 'border-transparent opacity-75 hover:opacity-100',
                        )}
                      >
                        <img
                          src={referenceImageUrl(poseThumbPath(angItem, poseDepthMode))}
                          alt={term(ang)}
                          loading="lazy"
                          className="aspect-square w-full rounded-md object-cover"
                        />
                        <span className="mt-0.5 block text-center text-[9px] text-muted-foreground">
                          {term(ang)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {filteredSingles.slice(0, shown).map((item) => {
            const picked = recipe.pose?.id === item.id
            const gIdx = filteredGroups.findIndex((g) => g.items.some((x) => x.id === item.id))
            const refKey = `builtin:${item.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={item.id}
                className="group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md"
              >
                <div
                  onClick={() => setViewer({ groupIndex: Math.max(0, gIdx), item })}
                  className="relative aspect-3/4 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
                >
                  <img
                    src={referenceImageUrl(poseThumbPath(item, poseDepthMode))}
                    alt={poseName(item)}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                    <span className="rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {isDefault ? t('试穿默认') : item.姿势编号}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(item)
                      }}
                      className={cn(
                        'grid size-7 place-items-center rounded-full bg-white/90 shadow-xs transition',
                        isFav ? 'text-rose-600' : 'text-zinc-500',
                      )}
                      aria-label={t('收藏')}
                    >
                      <HeartIcon className={cn('size-3.5', isFav && 'fill-current')} />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleUsePoseInTryOn(item)
                    }}
                    className={cn(
                      'absolute bottom-2 left-2 flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white shadow transition',
                      picked ? 'bg-emerald-600' : 'bg-black/75 hover:bg-primary',
                    )}
                  >
                    {picked ? <CheckIcon className="size-3" /> : <SparklesIcon className="size-3" />}
                    {t('去试穿')}
                  </button>
                </div>
                <div className="px-1.5 pt-2 pb-1">
                  <div className="line-clamp-2 text-xs font-semibold">{poseName(item)}</div>
                  <div className="mt-1 flex items-center justify-between gap-1">
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {item.id}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPose(item)}
                      className={cn(
                        'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium transition',
                        isDefault
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background text-foreground',
                      )}
                    >
                      {isDefault ? t('当前默认') : t('设为默认')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {shown < totalCount && (
        <div className="flex justify-center pt-2">
          <Button variant="outline" onClick={() => setShown((s) => s + 60)}>
            {t('加载更多（剩余 {n} {unit}）', {
              n: totalCount - shown,
              unit: viewMode === 'group' ? t('组') : t('张'),
            })}
          </Button>
        </div>
      )}

      {/* High-Res Viewer Dialog */}
      <Dialog open={Boolean(viewer)} onOpenChange={(o) => !o && setViewer(null)}>
        <DialogContent className="max-h-[90dvh] w-[95vw] max-w-4xl overflow-y-auto p-0 sm:max-w-4xl">
          {viewer &&
            (() => {
              const grp = filteredGroups[viewer.groupIndex]
              const it = viewer.item
              const picked =
                recipe.pose?.id === it.id && Boolean(recipe.pose?.useDepth) === poseDepthMode
              const activeImgPath = poseImagePath(it, poseDepthMode)
              const isDefault = settings.defaultPoseRef === `builtin:${it.id}`
              return (
                <div className="grid md:grid-cols-[1fr_300px]">
                  <div className="relative flex max-h-[78dvh] min-h-[min(360px,65dvh)] items-center justify-center bg-muted/60 p-4">
                    <ZoomViewport
                      imageUrl={referenceImageUrl(activeImgPath)}
                      alt={poseName(it)}
                      className="min-h-0 h-[58dvh]"
                    />
                    {grp && grp.order.length > 1 && (
                      <>
                        <Button
                          variant="secondary"
                          size="icon"
                          aria-label={t('上一张图片')}
                          className="absolute top-1/2 left-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                          onClick={() => {
                            const idx = grp.order.findIndex((x) => x.id === it.id)
                            const next = grp.order[(idx - 1 + grp.order.length) % grp.order.length]
                            setViewer({ groupIndex: viewer.groupIndex, item: next })
                          }}
                        >
                          <ChevronLeftIcon className="size-4" />
                        </Button>
                        <Button
                          variant="secondary"
                          size="icon"
                          aria-label={t('下一张图片')}
                          className="absolute top-1/2 right-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                          onClick={() => {
                            const idx = grp.order.findIndex((x) => x.id === it.id)
                            const next = grp.order[(idx + 1) % grp.order.length]
                            setViewer({ groupIndex: viewer.groupIndex, item: next })
                          }}
                        >
                          <ChevronRightIcon className="size-4" />
                        </Button>
                      </>
                    )}
                  </div>

                  <div className="flex flex-col justify-between gap-4 border-t p-5 md:border-t-0 md:border-l">
                    <div className="space-y-4">
                      <DialogHeader>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge>{it.姿势编号}</Badge>
                          <Badge variant="outline">{term(it.角度)}</Badge>
                          <div className="ml-auto inline-flex items-center rounded-md border bg-muted p-0.5">
                            <button
                              type="button"
                              onClick={() => setPoseDepthMode(false)}
                              className={cn(
                                'rounded px-2 py-0.5 text-[11px] font-medium transition',
                                !poseDepthMode
                                  ? 'bg-background text-foreground shadow-2xs'
                                  : 'text-muted-foreground',
                              )}
                            >
                              {t('白模')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPoseDepthMode(true)}
                              className={cn(
                                'rounded px-2 py-0.5 text-[11px] font-medium transition',
                                poseDepthMode
                                  ? 'bg-primary text-primary-foreground shadow-2xs'
                                  : 'text-muted-foreground',
                              )}
                            >
                              {t('深度图')}
                            </button>
                          </div>
                        </div>
                        <DialogTitle className="mt-2 text-lg leading-snug">
                          {poseName(it)}
                        </DialogTitle>
                      </DialogHeader>

                      <div className="flex items-center justify-between rounded-lg bg-muted px-2.5 py-1.5 font-mono text-xs">
                        <span className="truncate">{it.id}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(it.id)
                            toast.success(t('已复制姿势 ID'))
                          }}
                          className="ml-2 shrink-0 text-primary hover:underline"
                        >
                          <CopyIcon className="size-3.5" />
                        </button>
                      </div>

                      {grp && (
                        <div>
                          <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                            {t('切换视角（← / →）')}
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {ANGLES.map((ang) => {
                              const angItem = grp.angles[ang]
                              if (!angItem) return null
                              return (
                                <button
                                  key={ang}
                                  type="button"
                                  onClick={() =>
                                    setViewer({ groupIndex: viewer.groupIndex, item: angItem })
                                  }
                                  className={cn(
                                    'overflow-hidden rounded-lg border p-0.5',
                                    angItem.id === it.id
                                      ? 'border-primary bg-muted'
                                      : 'border-transparent opacity-70',
                                  )}
                                >
                                  <img
                                    src={referenceImageUrl(poseThumbPath(angItem, poseDepthMode))}
                                    alt={term(ang)}
                                    className="aspect-square w-full rounded object-cover"
                                  />
                                  <span className="mt-0.5 block text-center text-[10px]">
                                    {term(ang)}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      <dl className="grid grid-cols-[68px_1fr] gap-y-1.5 text-xs">
                        <dt className="text-muted-foreground">{t('所属体系')}</dt>
                        <dd className="font-medium">{term(it.体系)}</dd>
                        <dt className="text-muted-foreground">{t('动作分类')}</dt>
                        <dd className="font-medium">{term(it.分类)}</dd>
                        <dt className="text-muted-foreground">{t('当前模式')}</dt>
                        <dd className="font-medium">
                          {poseDepthMode ? t('深度图 (Depth Map)') : t('3D 素体白模')}
                        </dd>
                        <dt className="text-muted-foreground">{t('原图尺寸')}</dt>
                        <dd className="font-medium">
                          900 × 1200 {poseDepthMode ? 'WebP' : 'PNG'}
                        </dd>
                      </dl>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Button onClick={() => handleUsePoseInTryOn(it)}>
                        <SparklesIcon className="size-4" />
                        {t('去试穿')}
                      </Button>
                      <Button
                        variant={isDefault ? 'secondary' : 'outline'}
                        onClick={() => void handleSetDefaultPose(it)}
                      >
                        {isDefault ? t('当前默认') : t('设为默认')}
                      </Button>
                      <Button
                        onClick={() => togglePose(it)}
                        variant={picked ? 'secondary' : 'outline'}
                      >
                        {picked ? (
                          <CheckIcon className="size-4" />
                        ) : (
                          <PlusIcon className="size-4" />
                        )}
                        {picked
                          ? t('已在角色配方中（点击移除）')
                          : t('加入角色配方（{mode}）', {
                              mode: poseDepthMode ? t('深度图') : t('白模'),
                            })}
                      </Button>
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={referenceImageUrl(activeImgPath)}
                            download={`${it.id}${poseDepthMode ? '_depth.webp' : '.png'}`}
                          >
                            <DownloadIcon className="size-3.5" />
                            {poseDepthMode ? t('下载深度图') : t('下载 PNG')}
                          </a>
                        </Button>
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={referenceImageUrl(activeImgPath)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <ExternalLinkIcon className="size-3.5" />
                            {t('新窗口原图')}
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
    </GallerySubheader>
  )
}
