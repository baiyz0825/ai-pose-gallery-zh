import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FilterIcon,
  FlameIcon,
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
import { portraitsQuery } from '@/api/gallery'
import { GallerySubheader } from '@/components/atelier/GallerySubheader'
import { EmptyState } from '@/components/common/EmptyState'
import { ZoomViewport } from '@/components/common/ZoomViewport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { localSearchText, portraitStyle, portraitTitle, t, term } from '@/i18n'
import { referenceImageUrl } from '@/lib/recipeImages'
import { cn } from '@/lib/utils'
import { useAtelier } from '@/store/atelierStore'
import { useStudio } from '@/store/studioStore'
import type { UserReferenceItem } from '@/types/atelier'
import type { PortraitItem } from '@/types/gallery'

export const Route = createFileRoute('/portraits')({
  staticData: { title: '模特底图库' },
  loader: ({ context }) => context.queryClient.ensureQueryData(portraitsQuery),
  pendingComponent: () => <Skeleton className="h-[540px] rounded-[22px]" />,
  component: PortraitsPage,
})

const HAIRS = ['短发', '中发', '中长发', '长发'] as const

function PortraitsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: portraits } = useSuspenseQuery(portraitsQuery)
  const { togglePortrait } = useStudio()
  const {
    userReferences,
    favoriteRefKeys,
    settings,
    updateAtelierSettings,
    setOverridePortraitRefKey,
  } = useAtelier()

  const [scope, setScope] = useState<'all' | 'mine' | 'fav'>('all')
  const [section, setSection] = useState<'' | '正脸参考' | '造型氛围'>('')
  const [hair, setHair] = useState('')
  const [styleName, setStyleName] = useState('all')
  const [onlyHot, setOnlyHot] = useState(false)
  const [query, setQuery] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [shown, setShown] = useState(60)
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  const [detailUserRef, setDetailUserRef] = useState<UserReferenceItem | null>(null)

  const userPortraits = useMemo(
    () => userReferences.filter((item) => item.kind === 'portraits'),
    [userReferences],
  )

  const styleOptions = useMemo(() => {
    const sub = portraits.filter(
      (p) => (!section || p.分区 === section) && (!hair || p.发长 === hair),
    )
    return [...new Set(sub.map((p) => p.发型名称).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    )
  }, [portraits, section, hair])

  const q = query.trim().toLowerCase()

  const queryMatchedUserPortraits = useMemo(() => {
    return userPortraits.filter((ref) => {
      if (q && !`${ref.title} ${ref.subtitle || ''} ${ref.id}`.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [userPortraits, q])

  const queryMatchedBuiltins = useMemo(() => {
    return portraits.filter((item) => {
      if (hair && item.发长 !== hair) return false
      if (styleName !== 'all' && item.发型名称 !== styleName) return false
      if (onlyHot && !item.热门) return false
      if (
        q &&
        !`${item.检索} ${localSearchText([item.分区, item.发长, item.发型名称, item.标题])}`
          .toLowerCase()
          .includes(q)
      ) {
        return false
      }
      return true
    })
  }, [portraits, hair, styleName, onlyHot, q])

  const filteredUserRefs = useMemo(() => {
    if (section || hair || styleName !== 'all' || onlyHot) {
      if (scope !== 'mine') {
        return []
      }
    }
    return queryMatchedUserPortraits.filter((ref) => {
      const refKey = `user:${ref.id}`
      if (scope === 'fav' && !favoriteRefKeys.includes(refKey)) return false
      return true
    })
  }, [queryMatchedUserPortraits, scope, favoriteRefKeys, section, hair, styleName, onlyHot])

  const filteredBuiltins = useMemo(() => {
    if (scope === 'mine') return []
    return queryMatchedBuiltins.filter((item) => {
      if (scope === 'fav' && !favoriteRefKeys.includes(`builtin:${item.id}`)) return false
      if (section && item.分区 !== section) return false
      return true
    })
  }, [queryMatchedBuiltins, scope, favoriteRefKeys, section])

  const currentItem = viewerIndex !== null ? filteredBuiltins[viewerIndex] : null

  useEffect(() => {
    if (viewerIndex === null || !filteredBuiltins.length) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setViewerIndex((viewerIndex + 1) % filteredBuiltins.length)
      } else if (e.key === 'ArrowLeft') {
        setViewerIndex((viewerIndex - 1 + filteredBuiltins.length) % filteredBuiltins.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [viewerIndex, filteredBuiltins.length])

  const handleSetDefaultRef = async (refKey: string, label: string) => {
    try {
      setOverridePortraitRefKey(null)
      await updateAtelierSettings({ defaultPortraitRef: refKey })
      toast.success(t('已设「{name}」为试穿默认', { name: label }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('设置默认失败'))
    }
  }

  const handleUseOnceInTryOn = (refKey: string, label: string, builtinItem?: PortraitItem) => {
    setOverridePortraitRefKey(refKey)
    if (builtinItem) {
      togglePortrait(builtinItem)
    }
    setViewerIndex(null)
    setDetailUserRef(null)
    void navigate({ to: '/studio' })
    toast.success(t('已带入「{name}」至 AI 试穿', { name: label }))
  }

  const handleToggleFav = async (refKey: string) => {
    try {
      await toggleReferenceFavorite(refKey, 'portraits')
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

  const favCount = useMemo(
    () =>
      queryMatchedUserPortraits.filter((r) => favoriteRefKeys.includes(`user:${r.id}`)).length +
      queryMatchedBuiltins.filter((p) => favoriteRefKeys.includes(`builtin:${p.id}`)).length,
    [queryMatchedUserPortraits, queryMatchedBuiltins, favoriteRefKeys],
  )
  const totalPortraitsCount = queryMatchedUserPortraits.length + queryMatchedBuiltins.length

  const extraFilterCount = (hair ? 1 : 0) + (styleName !== 'all' ? 1 : 0) + (onlyHot ? 1 : 0)

  return (
    <GallerySubheader kind="portraits">
      {/* Slim Avatar Generation Hint */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-stone)]/50 px-3 py-2 text-xs text-[var(--ink-secondary)]">
        <span>
          {t('内置人像库仅提供脸部与发型特写，不含身高胖瘦；推荐去设置捏出你的 2:3 全身底图')}
        </span>
        <button
          type="button"
          className="chip-btn sm shrink-0 is-active"
          onClick={() => void navigate({ to: '/settings' })}
        >
          {t('去捏人生成全身底图')}
        </button>
      </div>

      {/* Primary Toolbar: Scope + Section + Filter Button + Search */}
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
            {t('全部')} ({totalPortraitsCount})
          </button>
          <button
            type="button"
            className={`chip-btn sm ${scope === 'mine' ? 'is-active' : ''}`}
            onClick={() => {
              setScope('mine')
              setShown(60)
            }}
          >
            {t('我的上传')} ({queryMatchedUserPortraits.length})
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
          {scope !== 'mine' && (
            <>
              <span className="mx-0.5 text-[var(--border-strong)]">|</span>
              {(['', '正脸参考', '造型氛围'] as const).map((sec) => {
                const secPool =
                  scope === 'fav'
                    ? queryMatchedBuiltins.filter((p) =>
                        favoriteRefKeys.includes(`builtin:${p.id}`),
                      )
                    : queryMatchedBuiltins
                const secCount = sec
                  ? secPool.filter((p) => p.分区 === sec).length
                  : secPool.length
                return (
                  <button
                    key={sec || 'all-sec'}
                    type="button"
                    className={`chip-btn sm ${section === sec ? 'is-active' : ''}`}
                    onClick={() => {
                      setSection(sec)
                      setStyleName('all')
                      setShown(60)
                    }}
                  >
                    {sec ? term(sec) : t('全部分区')} ({secCount})
                  </button>
                )
              })}
            </>
          )}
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
              placeholder={t('搜发型 / 发色 / ID…')}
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

      {/* Collapsible Filter Tray */}
      {filtersOpen && (
        <div className="gallery-filter-tray space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-[var(--ink-secondary)]">{t('发长：')}</span>
            {HAIRS.map((h) => (
              <button
                key={h}
                type="button"
                className={`chip-btn sm ${hair === h ? 'is-active' : ''}`}
                onClick={() => {
                  setHair(hair === h ? '' : h)
                  setStyleName('all')
                  setShown(60)
                }}
              >
                {term(h)}
              </button>
            ))}
            <button
              type="button"
              className={`chip-btn sm ${onlyHot ? 'is-active' : ''}`}
              onClick={() => {
                setOnlyHot((v) => !v)
                setShown(60)
              }}
            >
              <FlameIcon className="size-3 text-orange-500" />
              {t('Top10 热门')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={styleName}
              onValueChange={(v) => {
                setStyleName(v)
                setShown(60)
              }}
            >
              <SelectTrigger className="h-8 w-56 bg-background text-xs">
                <SelectValue placeholder={t('全部 51 款日系发型')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部 51 款日系发型')}</SelectItem>
                {styleOptions.map((s) => (
                  <SelectItem key={s} value={s}>
                    {term(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => {
                setScope('all')
                setSection('')
                setHair('')
                setStyleName('all')
                setOnlyHot(false)
                setQuery('')
                setShown(60)
              }}
            >
              <RotateCcwIcon className="size-3" />
              {t('重置')}
            </Button>
          </div>
        </div>
      )}

      {/* Unified Grid (User Uploads + Built-in Portraits) */}
      {filteredUserRefs.length === 0 && filteredBuiltins.length === 0 ? (
        <EmptyState
          title={t('没有找到匹配的人像参考')}
          description={t('试试切换筛选范围，或点击右上角上传你的专属全身照')}
        />
      ) : (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filteredUserRefs.map((ref) => {
            const refKey = `user:${ref.id}`
            const isDefault = settings.defaultPortraitRef === refKey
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
                  className="relative aspect-4/5 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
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

                <div className="px-1.5 pt-2.5 pb-1">
                  <div className="line-clamp-1 text-xs leading-snug font-semibold">{ref.title}</div>
                  <div className="mt-1.5 flex items-center justify-between gap-1.5">
                    <span className="truncate text-[10px] text-muted-foreground">
                      {ref.subtitle || t('个人底图')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultRef(refKey, ref.title)}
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

          {filteredBuiltins.slice(0, shown).map((item, idx) => {
            const refKey = `builtin:${item.id}`
            const isDefault = settings.defaultPortraitRef === refKey
            const isFav = favoriteRefKeys.includes(refKey)
            const label = portraitStyle(item)
            return (
              <div
                key={item.id}
                className={cn(
                  'group flex flex-col overflow-hidden rounded-[20px] bg-muted p-2 transition hover:-translate-y-0.5 hover:shadow-md',
                  isDefault && 'ring-2 ring-[var(--ink-primary)]',
                )}
              >
                <div
                  onClick={() => setViewerIndex(idx)}
                  className="relative aspect-4/5 cursor-zoom-in overflow-hidden rounded-2xl bg-background"
                >
                  <img
                    src={referenceImageUrl(item.缩略图)}
                    alt={portraitTitle(item)}
                    loading="lazy"
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                    <span className="rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {isDefault ? t('当前默认') : term(item.分区)}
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
                  {item.热门 && (
                    <span className="absolute right-2 bottom-2 rounded-md bg-orange-500/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      🔥 Top10
                    </span>
                  )}
                </div>

                <div className="px-1.5 pt-2.5 pb-1">
                  <div className="line-clamp-1 text-xs leading-snug font-semibold">{label}</div>
                  <div className="mt-1.5 flex items-center justify-between gap-1.5 font-mono text-[10px] text-muted-foreground">
                    <span className="truncate">{item.id}</span>
                    <button
                      type="button"
                      onClick={() => void handleSetDefaultRef(refKey, label)}
                      className={cn(
                        'shrink-0 rounded-full px-2.5 py-1 font-sans text-[10px] font-medium transition',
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
        </div>
      )}

      {shown < filteredBuiltins.length && (
        <div className="flex justify-center pt-2">
          <Button variant="outline" onClick={() => setShown((s) => s + 60)}>
            {t('加载更多（剩余 {n} 张）', { n: filteredBuiltins.length - shown })}
          </Button>
        </div>
      )}

      {/* User Reference Detail Dialog */}
      <Dialog open={Boolean(detailUserRef)} onOpenChange={(o) => !o && setDetailUserRef(null)}>
        <DialogContent className="max-h-[92dvh] w-[94vw] max-w-3xl overflow-y-auto overscroll-contain p-0 sm:max-w-3xl">
          {detailUserRef &&
            (() => {
              const refKey = `user:${detailUserRef.id}`
              const isDefault = settings.defaultPortraitRef === refKey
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
                          {detailUserRef.subtitle || t('个人上传底图')}
                        </p>
                      </DialogHeader>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Button onClick={() => void handleSetDefaultRef(refKey, detailUserRef.title)}>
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

      {/* Built-in Portrait Detail Dialog */}
      <Dialog open={viewerIndex !== null} onOpenChange={(o) => !o && setViewerIndex(null)}>
        <DialogContent className="max-h-[92dvh] w-[94vw] max-w-4xl overflow-y-auto overscroll-contain p-0 sm:max-w-4xl">
          {currentItem &&
            viewerIndex !== null &&
            (() => {
              const refKey = `builtin:${currentItem.id}`
              const isDefault = settings.defaultPortraitRef === refKey
              const label = portraitStyle(currentItem)
              return (
                <div className="grid md:grid-cols-[1fr_320px]">
                  <div className="relative flex min-h-[240px] items-center justify-center bg-muted/60 p-3 md:min-h-[380px] md:p-4">
                    <ZoomViewport
                      imageUrl={referenceImageUrl(currentItem.原图)}
                      alt={portraitTitle(currentItem)}
                      className="min-h-0 h-[40dvh] md:h-[58dvh]"
                    />
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={t('上一张图片')}
                      className="absolute top-1/2 left-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                      onClick={() =>
                        setViewerIndex(
                          (viewerIndex - 1 + filteredBuiltins.length) % filteredBuiltins.length,
                        )
                      }
                    >
                      <ChevronLeftIcon className="size-4" />
                    </Button>
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={t('下一张图片')}
                      className="absolute top-1/2 right-3 min-h-11 min-w-11 -translate-y-1/2 rounded-full shadow"
                      onClick={() => setViewerIndex((viewerIndex + 1) % filteredBuiltins.length)}
                    >
                      <ChevronRightIcon className="size-4" />
                    </Button>
                  </div>

                  <div className="flex flex-col justify-between gap-4 border-t p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:border-t-0 md:border-l">
                    <div className="space-y-4">
                      <DialogHeader>
                        <div className="flex items-center gap-2">
                          <Badge>{term(currentItem.分区)}</Badge>
                          <Badge variant="outline">{term(currentItem.发长)}</Badge>
                          {currentItem.热门 && <Badge variant="secondary">🔥 Top10</Badge>}
                        </div>
                        <DialogTitle className="mt-2 text-base leading-snug">
                          {portraitTitle(currentItem)}
                        </DialogTitle>
                      </DialogHeader>

                      <div className="flex items-center justify-between rounded-lg bg-muted px-2.5 py-1.5 font-mono text-xs">
                        <span className="truncate">{currentItem.id}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(currentItem.id)
                            toast.success(t('已复制人像 ID'))
                          }}
                          className="ml-2 shrink-0 text-primary hover:underline"
                        >
                          <CopyIcon className="size-3.5" />
                        </button>
                      </div>

                      <dl className="grid grid-cols-[72px_1fr] gap-y-1.5 text-xs">
                        <dt className="text-muted-foreground">{t('发型款式')}</dt>
                        <dd className="font-medium">{label}</dd>
                        <dt className="text-muted-foreground">{t('原图尺寸')}</dt>
                        <dd className="font-medium">
                          {currentItem.宽} × {currentItem.高}
                        </dd>
                        <dt className="text-muted-foreground">{t('授权协议')}</dt>
                        <dd className="font-medium text-emerald-600 dark:text-emerald-400">
                          {t('CC0 1.0 公共领域（可商用）')}
                        </dd>
                      </dl>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Button onClick={() => void handleSetDefaultRef(refKey, label)}>
                        {isDefault ? t('当前已设默认') : t('设为试穿默认')}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => handleUseOnceInTryOn(refKey, label, currentItem)}
                      >
                        <SparklesIcon className="size-4" />
                        {t('仅本次带入试穿')}
                      </Button>
                      <div className="grid grid-cols-2 gap-2">
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={referenceImageUrl(currentItem.原图)}
                            download={`${currentItem.id}.webp`}
                          >
                            <DownloadIcon className="size-3.5" />
                            {t('下载高清原图')}
                          </a>
                        </Button>
                        <Button variant="outline" size="sm" asChild>
                          <a
                            href={referenceImageUrl(currentItem.原图)}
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
