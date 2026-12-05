import { useQuery } from '@tanstack/react-query'
import { LoaderCircleIcon, RotateCcwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { outfitVersionsQuery, outfitsQuery } from '@/api/outfits'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useStudio } from '@/store/studioStore'
import { t } from '@/i18n'

export function BusinessOutfitSelector() {
  const { recipe, setOutfitVersion } = useStudio()
  const outfits = useQuery(outfitsQuery)
  const [outfitId, setOutfitId] = useState(recipe.outfitId || '')

  useEffect(() => {
    if (recipe.outfitId && recipe.outfitId !== outfitId) setOutfitId(recipe.outfitId)
    if (!recipe.outfitId && recipe.outfitVersionId && outfits.data) {
      const match = outfits.data.find((outfit) => outfit.currentVersion.id === recipe.outfitVersionId)
      if (match) setOutfitId(match.id)
    }
  }, [outfitId, outfits.data, recipe.outfitId, recipe.outfitVersionId])

  const versions = useQuery({ ...outfitVersionsQuery(outfitId), enabled: Boolean(outfitId) })
  const selectedOutfit = outfits.data?.find((outfit) => outfit.id === outfitId)
  const versionOptions = versions.data || (selectedOutfit ? [selectedOutfit.currentVersion] : [])

  return (
    <div className="col-span-full space-y-3 rounded-xl border border-border/70 bg-background p-3" data-testid="business-outfit-selector">
      <div>
        <h3 className="text-sm font-semibold">{t('业务 Outfit')}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t('从业务数据中选择已持久化的 Outfit 版本，生成时只发送持久化引用。')}</p>
      </div>
      {outfits.isLoading ? (
        <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />{t('正在加载业务 Outfit…')}</div>
      ) : outfits.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>{t('业务 Outfit 数据加载失败，请检查业务服务配置。')}</span>
          <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => void outfits.refetch()}><RotateCcwIcon className="size-3.5" />{t('重试')}</Button>
        </div>
      ) : outfits.data?.length === 0 ? (
        <div role="status" className="text-xs text-muted-foreground">{t('暂无可用的业务 Outfit，请先在业务服务中创建。')}</div>
      ) : (
        <div className="grid gap-3 @lg/section:grid-cols-2">
          <label className="grid gap-1.5 text-xs font-medium">
            {t('Outfit')}
            <Select value={outfitId} onValueChange={(value) => { setOutfitId(value); setOutfitVersion(null) }}>
              <SelectTrigger aria-label={t('选择 Outfit')} className="bg-background text-xs"><SelectValue placeholder={t('请选择 Outfit')} /></SelectTrigger>
              <SelectContent>{outfits.data?.map((outfit) => <SelectItem key={outfit.id} value={outfit.id}>{outfit.name}</SelectItem>)}</SelectContent>
            </Select>
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t('Outfit 版本')}
            {versions.isLoading ? (
              <div role="status" className="flex h-9 items-center gap-2 rounded-xl border bg-background px-3 text-muted-foreground"><LoaderCircleIcon className="size-3.5 animate-spin motion-reduce:animate-none" />{t('正在加载版本…')}</div>
            ) : versions.isError ? (
              <div role="alert" className="flex min-h-9 items-center gap-2 text-destructive"><span>{t('版本加载失败')}</span><Button type="button" variant="ghost" size="sm" className="min-h-9" onClick={() => void versions.refetch()}>{t('重试')}</Button></div>
            ) : versionOptions.length === 0 ? (
              <div role="status" className="flex h-9 items-center rounded-xl border bg-background px-3 text-muted-foreground">{t('暂无版本')}</div>
            ) : (
              <Select value={recipe.outfitVersionId || ''} onValueChange={(value) => {
                const version = versionOptions.find((item) => item.id === value)
                if (version) setOutfitVersion(version)
              }}>
                <SelectTrigger aria-label={t('选择 Outfit 版本')} className="bg-background text-xs"><SelectValue placeholder={t('请选择版本')} /></SelectTrigger>
                <SelectContent>{versionOptions.map((version) => <SelectItem key={version.id} value={version.id}>v{version.version}</SelectItem>)}</SelectContent>
              </Select>
            )}
          </label>
        </div>
      )}
      {recipe.outfitVersionId && <p className="text-[11px] text-muted-foreground">{t('已绑定业务版本')}：{recipe.outfitVersionId}{recipe.wardrobeItemVersionId ? ` · ${t('成员服装版本')}：${recipe.wardrobeItemVersionId}` : ''}</p>}
    </div>
  )
}
