import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { analyzeWardrobeImport, commitWardrobeImport, uploadAsset } from '@/api/wardrobe'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { normalizeCategoryToZh } from '@/lib/composeRules'
import type { WardrobeSeason } from '@/types/wardrobe'

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

interface DraftRow {
  id: string
  assetId: string
  cutoutAssetId?: string | null
  imageUrl: string
  name: string
  category: string
  season: WardrobeSeason
  colorHex?: string
  colorName?: string
  material?: string
  tags?: string[]
  confidence: number
  selected: boolean
  duplicate?: boolean
}

export function SmartImportSheet({
  open,
  categories,
  defaultCategory,
  onClose,
}: {
  open: boolean
  categories: string[]
  defaultCategory?: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [stage, setStage] = useState<'pick' | 'analyzing' | 'review'>('pick')
  const [sessionId, setSessionId] = useState<string | undefined>(undefined)
  const [analyzeMode, setAnalyzeMode] = useState<string>('fallback')
  const [drafts, setDrafts] = useState<DraftRow[]>([])
  const [committing, setCommitting] = useState(false)
  const [statusHint, setStatusHint] = useState('')

  // Quick manual upload fallback state if user wants a single direct item
  const [quickFile, setQuickFile] = useState<File | null>(null)

  if (!open) return null

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const selectedFiles = Array.from(files).slice(0, 20)
    const oversized = selectedFiles.find((f) => f.size > MAX_UPLOAD_BYTES)
    if (oversized) {
      toast.error(t('图片「{name}」超过 12MB 限制', { name: oversized.name }))
      return
    }

    setStage('analyzing')
    setStatusHint(t('正在上传图片至本地资产库…'))
    try {
      const uploaded = []
      for (const file of selectedFiles) {
        const asset = await uploadAsset(file, {
          kind: 'wardrobe',
          source: 'import',
          filename: file.name,
        })
        uploaded.push({ file, asset })
      }

      setStatusHint(t('正在拆分单品、透明抠图与颜色打标…'))
      try {
        const res = await analyzeWardrobeImport(uploaded.map((u) => u.asset.id))
        setSessionId(res.sessionId)
        setAnalyzeMode(res.mode)
        setDrafts(
          res.drafts.map((d) => ({
            id: d.id,
            assetId: d.assetId,
            cutoutAssetId: d.cutoutAssetId,
            imageUrl: d.imageUrl,
            name: d.name,
            category: normalizeCategoryToZh(d.category),
            season: d.season || '四季',
            colorHex: d.colorHex,
            colorName: d.colorName,
            material: d.material,
            tags: d.tags,
            confidence: d.confidence,
            selected: true,
            duplicate: d.duplicate,
          })),
        )
        setStage('review')
      } catch {
        // Graceful fallback if import/analyze endpoint isn't available yet:
        // keep uploaded real assetIds so user can review & commit directly!
        setSessionId(undefined)
        setAnalyzeMode('fallback')
        setDrafts(
          uploaded.map(({ file, asset }, idx) => ({
            id: `draft-${idx}-${asset.id}`,
            assetId: asset.id,
            imageUrl: asset.contentUrl,
            name: file.name.replace(/\.[^.]+$/, '') || t('新衣物 {n}', { n: idx + 1 }),
            category:
              defaultCategory && defaultCategory !== '全部' && defaultCategory !== '套装'
                ? defaultCategory
                : '上衣',
            season: '四季',
            confidence: 70,
            selected: true,
          })),
        )
        setStage('review')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('上传图片失败'))
      setStage('pick')
    }
  }

  const handleCommit = async () => {
    const chosen = drafts.filter((d) => d.selected)
    if (chosen.length === 0) return
    setCommitting(true)
    try {
      await commitWardrobeImport({
        sessionId,
        items: chosen.map((d) => ({
          name: d.name.trim() || t('未命名单品'),
          category: d.category || '其他',
          season: d.season,
          assetId: d.assetId,
          cutoutAssetId: d.cutoutAssetId ?? undefined,
          colorHex: d.colorHex,
          colorName: d.colorName,
          material: d.material,
          tags: d.tags,
        })),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'categories'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'health'] }),
        queryClient.invalidateQueries({ queryKey: ['assets'] }),
      ])
      toast.success(t('已成功入库 {n} 件单品', { n: chosen.length }))
      setStage('pick')
      setDrafts([])
      setQuickFile(null)
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('批量入库失败'))
    } finally {
      setCommitting(false)
    }
  }

  const resetAndClose = () => {
    if (stage === 'analyzing' || committing) return
    setStage('pick')
    setDrafts([])
    setQuickFile(null)
    onClose()
  }

  return (
    <div className="sheet-backdrop" onClick={resetAndClose}>
      <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <div className="sheet-head">
          <div>
            <h3>{t('智能录入衣橱')}</h3>
            <p>{t('自动检测多件单品、透明抠图、元数据打标与重复提醒')}</p>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            onClick={resetAndClose}
            aria-label={t('关闭')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          hidden
          onChange={(e) => {
            const files = e.target.files
            if (files?.[0]) setQuickFile(files[0])
            void handleFilesSelected(files)
            e.target.value = ''
          }}
        />

        {stage === 'pick' && (
          <div className="import-pick-grid">
            <button
              type="button"
              className="import-drop-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="upload" size={24} />
              <strong>{t('从相册批量上传（单张 ≤ 12MB）')}</strong>
              <span>{t('支持 PNG / JPEG / WebP，自动透明抠图、分类打标与重复检测')}</span>
            </button>
            {quickFile && (
              <p className="text-center text-xs text-muted-foreground">{quickFile.name}</p>
            )}
          </div>
        )}

        {stage === 'analyzing' && (
          <div className="analyzing-box">
            <div className="spinner-ring" />
            <strong>{statusHint || t('正在拆分单品与透明抠图…')}</strong>
            <p>{t('同步提取颜色、面料、分类与相似度去重')}</p>
          </div>
        )}

        {stage === 'review' && (
          <>
            <div className="import-review-list">
              {drafts.map((d) => (
                <div key={d.id} className="import-review-row">
                  <input
                    type="checkbox"
                    checked={d.selected}
                    onChange={() =>
                      setDrafts((prev) =>
                        prev.map((x) => (x.id === d.id ? { ...x, selected: !x.selected } : x)),
                      )
                    }
                  />
                  <div className="import-thumb">
                    <img src={d.imageUrl} alt={d.name} />
                  </div>
                  <div className="import-meta">
                    <input
                      className="field-input sm"
                      value={d.name}
                      onChange={(e) =>
                        setDrafts((prev) =>
                          prev.map((x) => (x.id === d.id ? { ...x, name: e.target.value } : x)),
                        )
                      }
                    />
                    <div className="import-badges">
                      <select
                        className="field-select compact"
                        style={{ height: 24, fontSize: 11, padding: '0 6px' }}
                        value={d.category}
                        onChange={(e) =>
                          setDrafts((prev) =>
                            prev.map((x) => (x.id === d.id ? { ...x, category: e.target.value } : x)),
                          )
                        }
                      >
                        {Array.from(new Set([...categories, d.category])).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <select
                        className="field-select compact"
                        style={{ height: 24, fontSize: 11, padding: '0 6px' }}
                        value={d.season}
                        onChange={(e) =>
                          setDrafts((prev) =>
                            prev.map((x) =>
                              x.id === d.id ? { ...x, season: e.target.value as WardrobeSeason } : x,
                            ),
                          )
                        }
                      >
                        {(['春秋', '夏季', '冬季', '四季'] as WardrobeSeason[]).map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <span className={d.confidence < 80 ? 'is-warn' : 'is-ok'}>
                        {t('置信度 {n}%', { n: d.confidence })}
                      </span>
                      {d.duplicate && <span className="is-warn">{t('疑似重复')}</span>}
                      {analyzeMode === 'fallback' && <span>{t('待确认')}</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn-ghost"
                disabled={committing}
                onClick={() => setStage('pick')}
              >
                {t('重选')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                disabled={committing || drafts.filter((d) => d.selected).length === 0}
                onClick={() => void handleCommit()}
              >
                {committing
                  ? t('正在入库…')
                  : t('批量入库 ({n} 件)', { n: drafts.filter((d) => d.selected).length })}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
