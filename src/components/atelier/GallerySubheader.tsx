import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ReactNode, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import {
  createUserReference,
  deleteUserReference,
  referencesQuery,
  toggleReferenceFavorite,
} from '@/api/atelier'
import { uploadAsset } from '@/api/wardrobe'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { useAtelier } from '@/store/atelierStore'
import type { ReferenceKind, UserReferenceItem } from '@/types/atelier'

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024

export function GallerySubheader({
  kind,
  leftSlot,
  children,
}: {
  kind: ReferenceKind
  leftSlot?: ReactNode
  children?: ReactNode
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [uploading, setUploading] = useState(false)

  const {
    userReferences,
    favoriteRefKeys,
    settings,
    updateAtelierSettings,
    setOverridePortraitRefKey,
    setOverridePoseRefKey,
  } = useAtelier()

  const userItems = userReferences.filter((item) => item.kind === kind)

  const handleUploadFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(t('图片超过 12MB 限制'))
      return
    }
    setUploading(true)
    try {
      const asset = await uploadAsset(file, {
        kind: 'reference',
        source: 'upload',
        filename: file.name,
      })
      const title =
        file.name.replace(/\.[^.]+$/, '') ||
        (kind === 'poses' ? t('新动作参考') : kind === 'costumes' ? t('新服装灵感') : t('新试穿底图'))
      await createUserReference({
        kind,
        title,
        subtitle: t('刚刚上传'),
        assetId: asset.id,
        setAsDefault: kind !== 'costumes' && userItems.length === 0,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
      ])
      toast.success(t('已添加至参考图库'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('上传参考图失败'))
    } finally {
      setUploading(false)
    }
  }

  const handleSetDefault = async (item: UserReferenceItem) => {
    const refKey = `user:${item.id}`
    try {
      await updateAtelierSettings(
        kind === 'poses' ? { defaultPoseRef: refKey } : { defaultPortraitRef: refKey },
      )
      toast.success(t('已设「{name}」为试穿默认', { name: item.title }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('设置默认失败'))
    }
  }

  const handleUseInStudio = (item: UserReferenceItem) => {
    const refKey = `user:${item.id}`
    if (kind === 'costumes') {
      void navigate({ to: '/compose' })
      toast.success(t('已前往搭配台'))
      return
    }
    if (kind === 'poses') {
      setOverridePoseRefKey(refKey)
    } else {
      setOverridePortraitRefKey(refKey)
    }
    void navigate({ to: '/studio' })
    toast.success(t('已带入「{name}」至 AI 试穿', { name: item.title }))
  }

  const handleToggleFavorite = async (refKey: string) => {
    try {
      await toggleReferenceFavorite(refKey, kind)
      await queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('收藏操作失败'))
    }
  }

  const handleDeleteUserRef = async (id: string) => {
    try {
      await deleteUserReference(id)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
      ])
      toast.success(t('已移除参考图'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('删除参考图失败'))
    }
  }

  return (
    <section className="page-shell">
      <header className="app-topbar">
        <div className="topbar-left">{leftSlot}</div>
        <div className="topbar-center">
          <h1 className="topbar-title">{t('参考图库')}</h1>
        </div>
        <div className="topbar-right">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              void handleUploadFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="topbar-pill-btn"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Icon name="plus" size={14} />
            {uploading ? t('上传中…') : t('上传')}
          </button>
        </div>
      </header>

      <div className="subtab-bar">
        <button
          type="button"
          className={`subtab-item ${kind === 'poses' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/poses' })}
        >
          {t('动作参考')}
        </button>
        <button
          type="button"
          className={`subtab-item ${kind === 'costumes' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/costumes' })}
        >
          {t('服装灵感')}
        </button>
        <button
          type="button"
          className={`subtab-item ${kind === 'portraits' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/portraits' })}
        >
          {t('我的底图')}
        </button>
      </div>

      <div className="page-inner space-y-5">
        {userItems.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="eyebrow">{t('我的个人上传 ({n})', { n: userItems.length })}</span>
            </div>
            <div className="lookbook-grid">
              {userItems.map((ref) => {
                const refKey = `user:${ref.id}`
                const isFav = favoriteRefKeys.includes(refKey)
                const isDefault =
                  (kind === 'poses' && settings.defaultPoseRef === refKey) ||
                  (kind === 'portraits' && settings.defaultPortraitRef === refKey)
                return (
                  <article key={ref.id} className="editorial-card">
                    <div
                      className="editorial-card-stage"
                      onClick={() => handleUseInStudio(ref)}
                    >
                      <img
                        src={ref.assetContentUrl}
                        alt={ref.title}
                        className="editorial-photo"
                      />
                      {isDefault && <span className="card-tag-tl is-dark">{t('试穿默认')}</span>}
                      <button
                        type="button"
                        className={`heart-float ${isFav ? 'is-fav' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleToggleFavorite(refKey)
                        }}
                      >
                        <Icon name="heart" size={14} filled={isFav} />
                      </button>
                    </div>
                    <div className="editorial-card-meta">
                      <strong>{ref.title}</strong>
                      <span>{ref.subtitle || t('个人上传')}</span>
                      <div className="ref-card-actions">
                        {kind !== 'costumes' && (
                          <button
                            type="button"
                            className={`chip-btn sm ${isDefault ? 'is-active' : ''}`}
                            onClick={() => void handleSetDefault(ref)}
                          >
                            {isDefault ? t('当前默认') : t('设为默认')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="chip-btn sm is-obsidian-outline"
                          onClick={() => handleUseInStudio(ref)}
                        >
                          {kind === 'costumes' ? t('一键套用') : t('去试穿')}
                        </button>
                        <button
                          type="button"
                          className="chip-btn sm"
                          style={{ color: 'var(--danger)' }}
                          onClick={() => void handleDeleteUserRef(ref.id)}
                          title={t('移除')}
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          </div>
        )}

        {children}
      </div>
    </section>
  )
}
