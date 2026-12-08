import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type ReactNode, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { createUserReference, referencesQuery } from '@/api/atelier'
import { uploadAsset } from '@/api/wardrobe'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { MAX_RAW_UPLOAD_BYTES } from '@/lib/imageUpload'
import { useAtelier } from '@/store/atelierStore'
import type { ReferenceKind } from '@/types/atelier'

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

  const { userReferences, activePortraitRef, activePoseRef } = useAtelier()

  const activeKind: 'portraits' | 'poses' = kind === 'poses' ? 'poses' : 'portraits'
  const userItems = userReferences.filter((item) => item.kind === activeKind)

  const handleUploadFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_RAW_UPLOAD_BYTES) {
      toast.error(t('图片超过 50MB 限制'))
      return
    }
    const isLarge = file.size > 8 * 1024 * 1024
    setUploading(true)
    try {
      const asset = await uploadAsset(file, {
        kind: 'reference',
        source: 'upload',
        filename: file.name,
      })
      const title =
        file.name.replace(/\.[^.]+$/, '') ||
        (activeKind === 'poses' ? t('新动作参考') : t('新试穿底图'))
      await createUserReference({
        kind: activeKind,
        title,
        subtitle: t('刚刚上传'),
        assetId: asset.id,
        setAsDefault: userItems.length === 0,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: referencesQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'settings'] }),
      ])
      toast.success(
        isLarge ? t('大图已自动压缩优化并添加至参考图库') : t('已添加至参考图库'),
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('上传参考图失败'))
    } finally {
      setUploading(false)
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
            accept="image/*"
            className="sr-only"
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
            {uploading
              ? t('上传中…')
              : activeKind === 'portraits'
                ? t('上传底图')
                : t('上传姿势')}
          </button>
        </div>
      </header>

      <div className="subtab-bar">
        <button
          type="button"
          className={`subtab-item ${activeKind === 'portraits' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/portraits' })}
        >
          {t('模特底图')}
        </button>
        <button
          type="button"
          className={`subtab-item ${activeKind === 'poses' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/poses' })}
        >
          {t('动作姿势')}
        </button>
      </div>

      {/* Persistent Current Try-On Equipment Bar */}
      <div className="gallery-equip-bar">
        <div className="gallery-equip-slots">
          <button
            type="button"
            className={`equip-slot-chip ${activeKind === 'portraits' ? 'is-current' : ''}`}
            onClick={() => void navigate({ to: '/portraits' })}
          >
            {activePortraitRef?.imageUrl && (
              <img src={activePortraitRef.imageUrl} alt={activePortraitRef.title} />
            )}
            <div className="equip-slot-meta">
              <small>{t('当前底图')}</small>
              <strong>{activePortraitRef?.title.split('·')[0] || t('未选择')}</strong>
            </div>
          </button>

          <button
            type="button"
            className={`equip-slot-chip ${activeKind === 'poses' ? 'is-current' : ''}`}
            onClick={() => void navigate({ to: '/poses' })}
          >
            {activePoseRef?.imageUrl && (
              <img src={activePoseRef.imageUrl} alt={activePoseRef.title} />
            )}
            <div className="equip-slot-meta">
              <small>{t('当前姿势')}</small>
              <strong>{activePoseRef?.title.split('·')[0] || t('未选择')}</strong>
            </div>
          </button>
        </div>

        <div className="gallery-equip-actions">
          <button
            type="button"
            className="chip-btn sm"
            onClick={() => void navigate({ to: '/compose' })}
          >
            {t('搭配台')}
          </button>
          <button
            type="button"
            className="btn-obsidian sm"
            onClick={() => void navigate({ to: '/studio' })}
          >
            <Icon name="spark" size={12} />
            {t('去试穿')}
          </button>
        </div>
      </div>

      <div className="page-inner space-y-4">{children}</div>
    </section>
  )
}
