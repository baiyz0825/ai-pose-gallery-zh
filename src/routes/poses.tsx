import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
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
  Trash2Icon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/notifications'
import {
  deleteUserReference,
  referencesQuery,
  toggleReferenceFavorite,
} from '@/api/atelier'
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
import type { UserReferenceItem } from '@/types/atelier'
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
  const { togglePose, safeMode, poseDepthMode, setPoseDepthMode } = useStudio()
  const {
    userReferences,
    favoriteRefKeys,
    settings,
    updateAtelierSettings,
    setOverridePoseRefKey,
  } = useAtelier()

  const [scope, setScope] = useState<'all' | 'mine' | 'fav'>('all')
  const [poseGuide, setPoseGuide] = useState(false)
  const [line, setLine] = useState('')
  const [category, setCategory] = useState('all')
  const [angle, setAngle] = useState('')
  const [viewMode, setViewMode] = useState<'group' | 'single'>('group')
  const [query, setQuery] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [shown, setShown] = useState(60)
  const [hoverAngles, setHoverAngles] = useState<Record<string, string>>({})
  const [viewer, setViewer] = useState<{ groupIndex: number; item: PoseItem } | null>(null)
  const [detailUserRef, setDetailUserRef] = useState<UserReferenceItem | null>(null)

  const userPoses = useMemo(
    () => userReferences.filter((item) => item.kind === 'poses'),
    [userReferences],
  )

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

  const categories = useMemo(() => {
    const filtered = baseItems.filter((x) => !activeLine || x.体系 === activeLine)
    return [...new Set(filtered.map((x) => x.分类).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    )
  }, [baseItems, activeLine])

  const q = query.trim().toLowerCase()

  const queryMatchedUserPoses = useMemo(() => {
    return userPoses.filter((ref) => {
      if (q && !`${ref.title} ${ref.subtitle || ''} ${ref.id}`.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [userPoses, q])

  const queryMatchedBaseItems = useMemo(() => {
    return baseItems.filter((it) => {
      if (category !== 'all' && it.分类 !== category) return false
      if (angle && it.角度 !== angle) return false
      if (
        q &&
        !`${it.姿势名称} ${it.id} ${it.分类} ${it.姿势编号} ${it.体系} ${localSearchText([poseName(it), it.分类, it.体系])}`
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      return true
    })
  }, [baseItems, category, angle, q])

  const filteredUserRefs = useMemo(() => {
    if ((activeLine || category !== 'all' || angle) && scope !== 'mine') {
      return []
    }
    return queryMatchedUserPoses.filter((ref) => {
      const refKey = `user:${ref.id}`
      if (scope === 'fav' && !favoriteRefKeys.includes(refKey)) return false
      return true
    })
  }, [queryMatchedUserPoses, scope, favoriteRefKeys, activeLine, category, angle])

  const filteredGroups = useMemo(() => {
    if (scope === 'mine') return []
    return baseGroups.filter((g) => {
      if (activeLine && g.system !== activeLine) return false
      if (category !== 'all' && g.category !== category) return false
      if (scope === 'fav' && !g.items.some((it) => favoriteRefKeys.includes(`builtin:${it.id}`))) {
        return false
      }
      return g.items.some((it) => {
        if (angle && it.角度 !== angle) return false
        if (
          q &&
          !`${it.姿势名称} ${it.id} ${it.分类} ${it.姿势编号} ${it.体系} ${localSearchText([poseName(it), it.分类, it.体系])}`
            .toLowerCase()
            .includes(q)
        ) {
          return false
        }
        return true
      })
    })
  }, [scope, baseGroups, activeLine, category, angle, q, favoriteRefKeys])

  const filteredSingles = useMemo(() => {
    if (scope === 'mine') return []
    return queryMatchedBaseItems.filter((it) => {
      if (scope === 'fav' && !favoriteRefKeys.includes(`builtin:${it.id}`)) return false
      if (activeLine && it.体系 !== activeLine) return false
      return true
    })
  }, [scope, queryMatchedBaseItems, activeLine, favoriteRefKeys])

  const resetFilters = () => {
    setScope('all')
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

  const handleSetDefaultPoseRef = async (refKey: string, label: string) => {
    try {
      setOverridePoseRefKey(null)
      await updateAtelierSettings({ defaultPoseRef: refKey })
      toast.success(t('已设「{name}」为试穿默认', { name: label }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('设置默认失败'))
    }
  }

  const handleUseOnceInTryOn = (refKey: string, label: string, builtinItem?: PoseItem) => {
    setOverridePoseRefKey(refKey)
    if (builtinItem) {
      togglePose(builtinItem)
    }
    setViewer(null)
    setDetailUserRef(null)
    void navigate({ to: '/studio' })
    toast.success(t('已带入「{name}」至 AI 试穿', { name: label }))
  }

  const handleToggleFav = async (refKey: string) => {
    try {
      await toggleReferenceFavorite(refKey, 'poses')
      await queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('收藏操作失败'))
    }
  }

  const handleDeleteUserRef = async (id: string) => {
    try {
      await deleteUserReference(id)
      setDetailUserRef(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
      ])
      toast.success(t('已移除参考图'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('删除参考图失败'))
    }
  }

  const totalBuiltinCount = viewMode === 'group' ? filteredGroups.length : filteredSingles.length
  const favCount = useMemo(
    () =>
      queryMatchedUserPoses.filter((r) => favoriteRefKeys.includes(`user:${r.id}`)).length +
      queryMatchedBaseItems.filter((p) => favoriteRefKeys.includes(`builtin:${p.id}`)).length,
    [queryMatchedUserPoses, queryMatchedBaseItems, favoriteRefKeys],
  )
  const totalPosesCount = queryMatchedUserPoses.length + queryMatchedBaseItems.length
  const systemPool = useMemo(
    () =>
      scope === 'fav'
        ? queryMatchedBaseItems.filter((it) => favoriteRefKeys.includes(`builtin:${it.id}`))
        : queryMatchedBaseItems,
    [scope, queryMatchedBaseItems, favoriteRefKeys],
  )
  const extraFilterCount = (category !== 'all' ? 1 : 0) + (angle ? 1 : 0) + (poseDepthMode ? 1 : 0)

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
      {/* Primary Row: Scope + Search + Filter toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={`chip-btn sm ${scope === 'all' ? 'is-active' : ''}`}
            onClick={() => {
              setScope('all')
              setShown(60)
            }}
          >
            {t('全部')} ({totalPosesCount})
          </button>
          <button
            type="button"
            className={`chip-btn sm ${scope === 'mine' ? 'is-active' : ''}`}
            onClick={() => {
              setScope('mine')
              setShown(60)
            }}
          >
            {t('我的上传')} ({queryMatchedUserPoses.length})
          </button>
          <button
            type="button"
            className={`chip-btn sm ${scope === 'fav' ? 'is-active' : ''}`}
            onClick={() => {
              setScope('fav')
              setShown(60)
            }}
          >
            {t('已收藏')} ({favCount})
          </button>
        </div>

        <div className="flex flex-1 items-center justify-end gap-2 sm:flex-initial">
          <div className="relative min-w-[160px] flex-1 sm:w-56 sm:flex-initial">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setShown(60)
              }}
              placeholder={t('搜姿势名称 / P001 / 分类…')}
              className="h-8 bg-background pl-8 text-xs"
            />
          </div>
          <button
            type="button"
            className={`chip-btn sm shrink-0 ${filtersOpen || extraFilterCount > 0 ? 'is-active' : ''}`}
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <FilterIcon className="size-3" />
            {t('筛选')}
            {extraFilterCount > 0 && ` (${extraFilterCount})`}
          </button>
        </div>
      </div>

      {/* Horizontal System Pills */}
      {scope !== 'mine' && (
        <div className="catalog-filter-row">
          <button
            type="button"
            className={`chip-btn sm ${activeLine === '' ? 'is-active' : ''}`}
            onClick={() => {
              setLine('')
              setCategory('all')
              setShown(60)
            }}
          >
            {t('全部体系')} ({systemPool.length})
          </button>
          {visibleLines.map((l) => {
            const cnt = systemPool.filter((x) => x.体系 === l).length
            if (cnt === 0 && activeLine !== l && (q || scope === 'fav' || category !== 'all' || angle)) {
              return null
            }
            const isNsfw = isNsfwPoseSystem(l)
            return (
              <button
                key={l}
                type="button"
                className={`chip-btn sm ${activeLine === l ? 'is-active' : ''}`}
                onClick={() => {
                  setLine(l)
                  setCategory('all')
                  setShown(60)
                }}
              >
                {term(l)} ({cnt}){isNsfw ? ' · 18+' : ''}
              </button>
            )
          })}
        </div>
      )}

      {/* Collapsible Filter Tray */}
      {filtersOpen && (
        <div className="gallery-filter-tray space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={`chip-btn sm ${!poseDepthMode ? 'is-active' : ''}`}
                onClick={() => setPoseDepthMode(false)}
              >
                {t('素体白模')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${poseDepthMode ? 'is-active' : ''}`}
                onClick={() => setPoseDepthMode(true)}
              >
                {t('深度图 (Depth)')}
              </button>
              <span className="mx-0.5 text-[var(--border-strong)]">|</span>
              <button
                type="button"
                className={`chip-btn sm ${viewMode === 'group' ? 'is-active' : ''}`}
                onClick={() => {
                  setViewMode('group')
                  setShown(60)
                }}
              >
                {t('分组')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${viewMode === 'single' ? 'is-active' : ''}`}
                onClick={() => {
                  setViewMode('single')
                  setShown(96)
                }}
              >
                {t('单张')}
              </button>
            </div>

            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={resetFilters}>
              <RotateCcwIcon className="size-3" />
              {t('重置')}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={category}
              onValueChange={(v) => {
                setCategory(v)
                setShown(60)
              }}
            >
              <SelectTrigger className="h-8 w-44 bg-background text-xs">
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

            <div className="flex flex-wrap items-center gap-1">
              {['', ...ANGLES].map((a) => (
                <button
                  key={a || 'all'}
                  type="button"
                  onClick={() => {
                    setAngle(a)
                    setShown(60)
                  }}
                  className={`chip-btn sm ${angle === a ? 'is-active' : ''}`}
                >
                  {a ? term(a) : t('全部视角')}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Unified User + Built-in Poses Grid */}
      {filteredUserRefs.length === 0 && totalBuiltinCount === 0 ? (
        <EmptyState
          title={t('没有找到匹配的姿势')}
          description={t('试试更换搜索词、切换筛选，或上传你自己的参考姿势')}
        />
      ) : viewMode === 'group' ? (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filteredUserRefs.map((ref) => {
            const refKey = `user:${ref.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={ref.id}
                className={cn(
                  'group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md',
                  isDefault && 'ring-2 ring-[var(--ink-primary)]',
                )}
              >
                <div
                  onClick={() => setDetailUserRef(ref)}
                  className="relative aspect-3/4 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
                >
                  <img
                    src={ref.assetContentUrl}
                    alt={ref.title}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                    <span className="rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {isDefault ? t('当前默认') : t('我的上传')}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(refKey)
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
                </div>
                <div className="px-1.5 pt-2.5 pb-1.5">
                  <div className="line-clamp-2 min-h-[34px] text-xs leading-snug font-semibold">
                    {ref.title}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                    <span className="truncate">{ref.subtitle || t('个人上传姿势')}</span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPoseRef(refKey, ref.title)}
                      className={cn(
                        'shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition',
                        isDefault
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background text-foreground hover:bg-primary/10',
                      )}
                    >
                      {isDefault ? t('当前默认') : t('设为默认')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}

          {filteredGroups.slice(0, shown).map((group, gIdx) => {
            const item = getActiveGroupItem(group)
            const refKey = `builtin:${item.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={group.key}
                className={cn(
                  'group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md',
                  isDefault && 'ring-2 ring-[var(--ink-primary)]',
                )}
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
                      {isDefault ? t('当前默认') : group.number}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(refKey)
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
                </div>

                <div className="px-1.5 pt-2.5 pb-1.5">
                  <div className="line-clamp-2 min-h-[34px] text-xs leading-snug font-semibold">
                    {poseName(group)}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                    <span className="truncate">{term(group.system)}</span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPoseRef(refKey, poseName(item))}
                      className={cn(
                        'shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition',
                        isDefault
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background text-foreground hover:bg-primary/10',
                      )}
                    >
                      {isDefault ? t('当前默认') : t('设为默认')}
                    </button>
                  </div>
                </div>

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
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {filteredUserRefs.map((ref) => {
            const refKey = `user:${ref.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={ref.id}
                className={cn(
                  'group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md',
                  isDefault && 'ring-2 ring-[var(--ink-primary)]',
                )}
              >
                <div
                  onClick={() => setDetailUserRef(ref)}
                  className="relative aspect-3/4 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
                >
                  <img
                    src={ref.assetContentUrl}
                    alt={ref.title}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                    <span className="rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {isDefault ? t('当前默认') : t('我的上传')}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(refKey)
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
                </div>
                <div className="px-1.5 pt-2 pb-1">
                  <div className="line-clamp-2 text-xs font-semibold">{ref.title}</div>
                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {t('我的上传')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPoseRef(refKey, ref.title)}
                      className={cn(
                        'shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition',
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

          {filteredSingles.slice(0, shown).map((item) => {
            const gIdx = filteredGroups.findIndex((g) => g.items.some((x) => x.id === item.id))
            const refKey = `builtin:${item.id}`
            const isDefault = settings.defaultPoseRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            return (
              <div
                key={item.id}
                className={cn(
                  'group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md',
                  isDefault && 'ring-2 ring-[var(--ink-primary)]',
                )}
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
                      {isDefault ? t('当前默认') : item.姿势编号}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleToggleFav(refKey)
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
                </div>
                <div className="px-1.5 pt-2 pb-1">
                  <div className="line-clamp-2 text-xs font-semibold">{poseName(item)}</div>
                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    <span className="truncate font-mono text-[10px] text-muted-foreground">
                      {item.id}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultPoseRef(refKey, poseName(item))}
                      className={cn(
                        'shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition',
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

      {shown < totalBuiltinCount && (
        <div className="flex justify-center pt-2">
          <Button variant="outline" onClick={() => setShown((s) => s + 60)}>
            {t('加载更多（剩余 {n} {unit}）', {
              n: totalBuiltinCount - shown,
              unit: viewMode === 'group' ? t('组') : t('张'),
            })}
          </Button>
        </div>
      )}

      {/* User Pose Reference Dialog */}
      <Dialog open={Boolean(detailUserRef)} onOpenChange={(o) => !o && setDetailUserRef(null)}>
        <DialogContent className="max-h-[92dvh] w-[94vw] max-w-3xl overflow-y-auto overscroll-contain p-0 sm:max-w-3xl">
          {detailUserRef &&
            (() => {
              const refKey = `user:${detailUserRef.id}`
              const isDefault = settings.defaultPoseRef === refKey
              return (
                <div className="grid md:grid-cols-[1fr_280px]">
                  <div className="flex min-h-[240px] items-center justify-center bg-muted/60 p-3 md:min-h-[360px] md:p-4">
                    <ZoomViewport
                      imageUrl={detailUserRef.assetContentUrl}
                      alt={detailUserRef.title}
                      className="min-h-0 h-[38dvh] md:h-[55dvh]"
                    />
                  </div>
                  <div className="flex flex-col justify-between gap-4 border-t p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:border-t-0 md:border-l">
                    <div className="space-y-3">
                      <DialogHeader>
                        <div className="flex items-center gap-2">
                          <Badge>{t('我的上传')}</Badge>
                          {isDefault && <Badge variant="secondary">{t('当前默认')}</Badge>}
                        </div>
                        <DialogTitle className="mt-2 text-base">{detailUserRef.title}</DialogTitle>
                        <p className="text-xs text-muted-foreground">
                          {detailUserRef.subtitle || t('个人上传姿势')}
                        </p>
                      </DialogHeader>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Button onClick={() => void handleSetDefaultPoseRef(refKey, detailUserRef.title)}>
                        {isDefault ? t('当前已设默认') : t('设为试穿默认')}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => handleUseOnceInTryOn(refKey, detailUserRef.title)}
                      >
                        <SparklesIcon className="size-4" />
                        {t('仅本次带入试穿')}
                      </Button>
                      <Button
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => void handleDeleteUserRef(detailUserRef.id)}
                      >
                        <Trash2Icon className="size-4" />
                        {t('移除上传')}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            })()}
        </DialogContent>
      </Dialog>

      {/* Built-in Pose Viewer Dialog */}
      <Dialog open={Boolean(viewer)} onOpenChange={(o) => !o && setViewer(null)}>
        <DialogContent className="max-h-[92dvh] w-[94vw] max-w-4xl overflow-y-auto overscroll-contain p-0 sm:max-w-4xl">
          {viewer &&
            (() => {
              const grp = filteredGroups[viewer.groupIndex]
              const it = viewer.item
              const activeImgPath = poseImagePath(it, poseDepthMode)
              const refKey = `builtin:${it.id}`
              const isDefault = settings.defaultPoseRef === refKey
              return (
                <div className="grid md:grid-cols-[1fr_300px]">
                  <div className="relative flex min-h-[240px] items-center justify-center bg-muted/60 p-3 md:min-h-[380px] md:p-4">
                    <ZoomViewport
                      imageUrl={referenceImageUrl(activeImgPath)}
                      alt={poseName(it)}
                      className="min-h-0 h-[40dvh] md:h-[58dvh]"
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

                  <div className="flex flex-col justify-between gap-4 border-t p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:border-t-0 md:border-l">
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
                      <Button onClick={() => void handleSetDefaultPoseRef(refKey, poseName(it))}>
                        {isDefault ? t('当前已设默认') : t('设为试穿默认')}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => handleUseOnceInTryOn(refKey, poseName(it), it)}
                      >
                        <SparklesIcon className="size-4" />
                        {t('仅本次带入试穿')}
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
