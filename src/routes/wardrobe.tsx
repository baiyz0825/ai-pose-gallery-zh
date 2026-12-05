import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ArchiveIcon, CheckIcon, Edit3Icon, PlusIcon, SearchIcon, Trash2Icon } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { wardrobeAssetsQuery, wardrobeItemQuery, wardrobeItemsQuery, archiveWardrobeItem, createWardrobeItem, createWardrobeVersion } from '@/api/wardrobe'
import { EmptyState } from '@/components/common/EmptyState'
import { PageHeader } from '@/components/common/PageHeader'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/lib/notifications'
import type { CreateWardrobeVersionPayload, WardrobeAssetSummary, WardrobeCategory, WardrobeItem, WardrobeStatus } from '@/types/wardrobe'

const CATEGORY_OPTIONS: Array<{ value: WardrobeCategory; label: string }> = [
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'onepiece', label: '连体' },
  { value: 'outerwear', label: '外套' },
  { value: 'underwear', label: '内衣' },
  { value: 'socks', label: '袜子' },
  { value: 'shoes', label: '鞋子' },
  { value: 'accessory', label: '配饰' },
  { value: 'other', label: '其他' },
]

const STATUS_LABELS: Record<WardrobeStatus, string> = {
  draft: '草稿',
  confirmed: '已确认',
  archived: '已归档',
}

type WardrobeFilterStatus = 'active' | 'archived'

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
    if (filters.status === 'archived' ? !isArchived : isArchived) return false
    if (filters.category !== 'all' && version.category !== filters.category) return false
    if (!query) return true

    const searchable = [
      item.id,
      item.slug,
      version.name,
      version.category,
      ...version.tags,
      typeof version.attributes === 'string' ? version.attributes : JSON.stringify(version.attributes ?? ''),
    ].join(' ').toLowerCase()
    return searchable.includes(query)
  })
}

function formatAttributes(attributes: unknown): string {
  if (attributes === undefined) return ''
  return JSON.stringify(attributes, null, 2) ?? ''
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function categoryLabel(category: WardrobeCategory): string {
  return CATEGORY_OPTIONS.find((option) => option.value === category)?.label ?? category
}

function statusVariant(status: WardrobeStatus): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'confirmed') return 'default'
  if (status === 'archived') return 'destructive'
  return 'secondary'
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请稍后重试'
}

export const Route = createFileRoute('/wardrobe')({
  staticData: { title: '衣橱' },
  loader: ({ context }) => Promise.all([
    context.queryClient.ensureQueryData(wardrobeItemsQuery(false)),
    context.queryClient.ensureQueryData(wardrobeAssetsQuery),
  ]),
  pendingComponent: () => <Skeleton className="h-[540px] rounded-[22px]" />,
  errorComponent: () => <EmptyState title="衣橱加载失败" description="无法读取衣橱数据，请检查业务服务后重试。" />,
  component: WardrobePage,
})

type EditorForm = {
  slug: string
  name: string
  category: WardrobeCategory
  status: WardrobeStatus
  tags: string
  attributes: string
  assetId: string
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
  if (!valuesEqual(form.attributes, current.attributes)) payload.attributes = form.attributes === undefined ? null : form.attributes
  if (form.assetId !== current.assetId) payload.assetId = form.assetId
  return Object.keys(payload).length === 0 ? null : payload
}

function emptyEditorForm(assets: WardrobeAssetSummary[]): EditorForm {
  return {
    slug: '',
    name: '',
    category: 'upper',
    status: 'draft',
    tags: '',
    attributes: '',
    assetId: assets[0]?.id ?? '',
  }
}

function editorFormForItem(item: WardrobeItem): EditorForm {
  const version = item.currentVersion
  return {
    slug: item.slug,
    name: version.name,
    category: version.category,
    status: version.status,
    tags: version.tags.join(', '),
    attributes: formatAttributes(version.attributes),
    assetId: version.assetId,
  }
}

function WardrobePage() {
  const queryClient = useQueryClient()
  const [filters, setFilters] = useState<WardrobeFilters>({ query: '', category: 'all', status: 'active' })
  const includeArchived = filters.status === 'archived'
  const { data: items } = useSuspenseQuery(wardrobeItemsQuery(includeArchived))
  const { data: assets } = useSuspenseQuery(wardrobeAssetsQuery)
  const wardrobeAssets = useMemo(() => assets.filter((asset) => asset.kind === 'wardrobe'), [assets])
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<WardrobeItem | null>(null)
  const [form, setForm] = useState<EditorForm>(() => emptyEditorForm(wardrobeAssets))
  const [formError, setFormError] = useState('')
  const [attributesError, setAttributesError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<WardrobeItem | null>(null)
  const [archiving, setArchiving] = useState(false)

  const filteredItems = useMemo(() => filterWardrobeItems(items, filters), [items, filters])
  const categories = useMemo(
    () => [...new Set(items.map((item) => item.currentVersion.category))].sort(),
    [items],
  )

  const openCreate = () => {
    setEditingItem(null)
    setForm(emptyEditorForm(wardrobeAssets))
    setFormError('')
    setAttributesError('')
    setEditorOpen(true)
  }

  const openEdit = (item: WardrobeItem) => {
    setEditingItem(item)
    setForm(editorFormForItem(item))
    setFormError('')
    setAttributesError('')
    setEditorOpen(true)
  }

  const closeEditor = () => {
    if (submitting) return
    setEditorOpen(false)
    setFormError('')
    setAttributesError('')
  }

  const invalidateWardrobeQueries = async (itemId?: string) => {
    const invalidations = [queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] })]
    if (itemId) invalidations.push(queryClient.invalidateQueries({ queryKey: wardrobeItemQuery(itemId).queryKey }))
    await Promise.all(invalidations)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setFormError('')
    setAttributesError('')

    let attributes: unknown | undefined
    if (form.attributes.trim()) {
      try {
        attributes = JSON.parse(form.attributes) as unknown
      } catch {
        setAttributesError('属性必须是有效的 JSON')
        return
      }
    }

    const name = form.name.trim()
    const slug = form.slug.trim()
    if (!name || (!editingItem && !slug) || !form.category || !form.assetId) {
      setFormError(editingItem ? '请填写名称、分类并选择资产' : '请填写 slug、名称、分类并选择资产')
      return
    }

    setSubmitting(true)
    try {
      if (editingItem) {
        const current = editingItem.currentVersion
        const tags = form.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
        const payload = buildWardrobeVersionPayload({
          name,
          category: form.category,
          status: form.status,
          tags,
          attributes,
          assetId: form.assetId,
        }, current)

        if (!payload) {
          setFormError('请至少修改一项内容')
          return
        }

        await createWardrobeVersion(editingItem.id, payload)
        await invalidateWardrobeQueries(editingItem.id)
        setEditorOpen(false)
        toast.success('衣橱单品已更新')
      } else {
        const tags = form.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
        await createWardrobeItem({
          slug,
          name,
          category: form.category,
          status: form.status === 'archived' ? 'draft' : form.status,
          tags,
          attributes,
          assetId: form.assetId,
        })
        await invalidateWardrobeQueries()
        setEditorOpen(false)
        toast.success('衣橱单品已创建')
      }
    } catch (error) {
      setFormError(getErrorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  const handleArchive = async () => {
    if (!archiveTarget) return
    setArchiving(true)
    try {
      await archiveWardrobeItem(archiveTarget.id)
      await invalidateWardrobeQueries(archiveTarget.id)
      if (editingItem?.id === archiveTarget.id) setEditorOpen(false)
      setArchiveTarget(null)
      toast.success('衣橱单品已归档')
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setArchiving(false)
    }
  }

  return (
    <>
      <PageHeader
        title="衣橱"
        description="管理业务服务中的服装资产与版本。"
        actions={
          <Button size="sm" onClick={openCreate} disabled={wardrobeAssets.length === 0}>
            <PlusIcon className="size-4" />
            新建单品
          </Button>
        }
      />

      <div className="grid gap-3 rounded-[22px] bg-muted p-4 @xl/main:grid-cols-[minmax(0,1fr)_200px_160px_auto]">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            placeholder="搜索名称、slug、标签或分类…"
            className="bg-background pl-9"
          />
        </div>
        <Select value={filters.category} onValueChange={(category) => setFilters((current) => ({ ...current, category }))}>
          <SelectTrigger className="w-full bg-background">
            <SelectValue placeholder="全部分类" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部分类</SelectItem>
            {categories.map((category) => <SelectItem key={category} value={category}>{categoryLabel(category as WardrobeCategory)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filters.status} onValueChange={(status: WardrobeFilterStatus) => setFilters((current) => ({ ...current, status }))}>
          <SelectTrigger className="w-full bg-background"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">当前单品</SelectItem>
            <SelectItem value="archived">已归档</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="ghost" size="sm" className="h-9" onClick={() => setFilters({ query: '', category: 'all', status: 'active' })}>
          重置
        </Button>
      </div>

      {wardrobeAssets.length === 0 && (
        <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground" role="status">
          暂无可用的衣橱资产，请先在业务资产服务中准备 kind 为 wardrobe 的图片。
        </div>
      )}

      {filteredItems.length === 0 ? (
        <EmptyState
          title={filters.status === 'archived' ? '暂无已归档单品' : '没有找到匹配的衣橱单品'}
          description={filters.status === 'archived' ? '归档的单品会显示在这里。' : '试试更换搜索词或切换筛选条件。'}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredItems.map((item) => {
            const version = item.currentVersion
            const status = item.status
            return (
              <Card key={item.id} className="overflow-hidden">
                <div className="aspect-4/3 overflow-hidden bg-muted">
                  <img src={version.assetContentUrl} alt={version.name} loading="lazy" className="h-full w-full object-cover transition duration-300 group-hover/card:scale-105" />
                </div>
                <CardHeader className="gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={statusVariant(status)}>{STATUS_LABELS[status]}</Badge>
                    <span className="text-xs text-muted-foreground">v{version.version}</span>
                  </div>
                  <CardTitle className="truncate" title={version.name}>{version.name}</CardTitle>
                  <p className="text-xs text-muted-foreground">{categoryLabel(version.category)} · {item.slug}</p>
                </CardHeader>
                <CardContent className="min-h-14">
                  {version.tags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {version.tags.map((tag) => <Badge key={tag} variant="outline" className="text-xs">{tag}</Badge>)}
                    </div>
                  ) : <span className="text-xs text-muted-foreground">暂无标签</span>}
                </CardContent>
                <CardFooter className="gap-2 border-t">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => openEdit(item)}>
                    <Edit3Icon className="size-3.5" />
                    编辑
                  </Button>
                  {status !== 'archived' && (
                    <Button variant="ghost" size="sm" onClick={() => setArchiveTarget(item)} aria-label={`归档 ${version.name}`}>
                      <ArchiveIcon className="size-3.5" />
                    </Button>
                  )}
                </CardFooter>
              </Card>
            )
          })}
        </div>
      )}

      <Dialog open={editorOpen} onOpenChange={(open) => { if (!open) closeEditor() }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingItem ? `编辑：${editingItem.currentVersion.name}` : '新建衣橱单品'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
            {!editingItem && (
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">Slug</span>
                <Input value={form.slug} onChange={(event) => setForm((current) => ({ ...current, slug: event.target.value }))} placeholder="linen-shirt" required />
              </label>
            )}
            {editingItem && <div className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">Slug：<span className="font-mono text-foreground">{editingItem.slug}</span></div>}
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">名称</span>
              <Input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="亚麻衬衫" required />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">分类</span>
                <Select value={form.category} onValueChange={(category: WardrobeCategory) => setForm((current) => ({ ...current, category }))}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{CATEGORY_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">状态</span>
                <Select value={form.status} onValueChange={(status: WardrobeStatus) => setForm((current) => ({ ...current, status }))}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">草稿</SelectItem>
                    <SelectItem value="confirmed">已确认</SelectItem>
                    {editingItem && <SelectItem value="archived">已归档</SelectItem>}
                  </SelectContent>
                </Select>
              </label>
            </div>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">衣橱资产</span>
              <Select value={form.assetId || undefined} onValueChange={(assetId) => setForm((current) => ({ ...current, assetId }))}>
                <SelectTrigger className="w-full"><SelectValue placeholder="选择已有资产" /></SelectTrigger>
                <SelectContent>
                  {wardrobeAssets.map((asset) => <SelectItem key={asset.id} value={asset.id}>{asset.id} · {asset.mime}</SelectItem>)}
                </SelectContent>
              </Select>
              {wardrobeAssets.length === 0 && <p className="text-xs text-destructive">没有可选的 wardrobe 资产。</p>}
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">标签</span>
              <Input value={form.tags} onChange={(event) => setForm((current) => ({ ...current, tags: event.target.value }))} placeholder="linen, summer, casual" />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">属性 JSON（可选）</span>
              <Textarea value={form.attributes} onChange={(event) => { setAttributesError(''); setForm((current) => ({ ...current, attributes: event.target.value })) }} placeholder='{"color":"white"}' rows={5} className="font-mono text-xs" aria-invalid={Boolean(attributesError)} />
              {attributesError && <p className="text-xs text-destructive" role="alert">{attributesError}</p>}
            </label>
            {formError && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{formError}</p>}
            <DialogFooter>
              {editingItem && editingItem.status !== 'archived' && <Button type="button" variant="ghost" className="text-destructive hover:text-destructive sm:mr-auto" onClick={() => setArchiveTarget(editingItem)} disabled={submitting}><Trash2Icon className="size-3.5" />归档</Button>}
              <Button type="button" variant="outline" onClick={closeEditor} disabled={submitting}>取消</Button>
              <Button type="submit" disabled={submitting || wardrobeAssets.length === 0}>
                {submitting ? '保存中…' : <><CheckIcon className="size-4" />保存</>}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(archiveTarget)} onOpenChange={(open) => { if (!open && !archiving) setArchiveTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>归档衣橱单品？</AlertDialogTitle>
            <AlertDialogDescription>
              {archiveTarget ? `“${archiveTarget.currentVersion.name}”将从当前单品列表中隐藏，你仍可在“已归档”筛选中查看。` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={archiving}>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={archiving} onClick={(event) => { event.preventDefault(); void handleArchive() }}>
              {archiving ? '归档中…' : '确认归档'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
