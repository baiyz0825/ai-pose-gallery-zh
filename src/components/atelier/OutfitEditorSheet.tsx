import { useState } from 'react'
import { toast } from '@/lib/notifications'
import { createOutfit, createOutfitVersion, patchOutfit, type Outfit } from '@/api/outfits'
import { Icon } from '@/components/atelier/Icons'
import { OutfitCollage } from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import {
  applyOutfitItemToggle,
  deriveOutfitMetadata,
  getWardrobeItemCategory,
  getWardrobeItemImage,
  isItemArchived,
  OUTFIT_SCENES,
} from '@/lib/composeRules'
import { exportAndUploadOutfitComposite } from '@/lib/outfitCanvasExport'
import type { OutfitScene } from '@/types/atelier'
import type { WardrobeItem } from '@/types/wardrobe'

export function OutfitEditorSheet({
  categories,
  outfit,
  isNew,
  wardrobe,
  onClose,
  onSaved,
}: {
  categories: string[]
  outfit: {
    id?: string
    name: string
    scene: OutfitScene | string
    itemIds: string[]
  }
  isNew: boolean
  wardrobe: WardrobeItem[]
  onClose: () => void
  onSaved: (saved: Outfit) => void
}) {
  const [name, setName] = useState(outfit.name)
  const [scene, setScene] = useState<string>(outfit.scene || '日常通勤')
  const [itemIds, setItemIds] = useState<string[]>(outfit.itemIds)
  const [activeSlot, setActiveSlot] = useState<string>(categories[0] ?? '外套')
  const [saving, setSaving] = useState(false)

  const activeWardrobe = wardrobe.filter((g) => !isItemArchived(g))

  const toggleSlotItem = (item: WardrobeItem) => {
    const { nextIds, reason } = applyOutfitItemToggle(itemIds, item, activeWardrobe, {
      minOne: false,
    })
    if (reason === 'dress_replaced_separates') {
      toast.info(t('已切换连衣裙，自动收起上下装'))
    }
    setItemIds(nextIds)
  }

  const previewItems = itemIds
    .map((id) => activeWardrobe.find((w) => w.id === id))
    .filter((g): g is WardrobeItem => Boolean(g))

  const handleSave = async () => {
    if (previewItems.length === 0) {
      toast.info(t('请至少选择一件单品'))
      return
    }
    const finalName = name.trim() || `${scene} · 套装`
    setSaving(true)
    try {
      const composite = await exportAndUploadOutfitComposite(previewItems, { mode: 'mannequin' })
      const meta = deriveOutfitMetadata(previewItems)
      const members = previewItems.map((item) => ({
        slot: getWardrobeItemCategory(item),
        wardrobeItemVersionId: item.currentVersion.id,
      }))

      let saved: Outfit
      if (isNew || !outfit.id) {
        saved = await createOutfit({
          name: finalName,
          scene,
          season: meta.season,
          tempRange: meta.tempRange,
          styleTags: meta.styleTags,
          canonicalAssetId: composite.id,
          members,
        })
      } else {
        await patchOutfit(outfit.id, {
          name: finalName,
          scene,
          season: meta.season,
          tempRange: meta.tempRange,
          styleTags: meta.styleTags,
          canonicalAssetId: composite.id,
        })
        saved = await createOutfitVersion(outfit.id, {
          members,
          canonicalAssetId: composite.id,
        })
      }
      toast.success(t('已保存衣橱套装「{name}」', { name: saved.name }))
      onSaved(saved)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存套装失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="sheet-backdrop" onClick={() => !saving && onClose()}>
      <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grabber" />
        <div className="sheet-head">
          <div>
            <h3>{t('编辑套装槽位与元数据')}</h3>
            <p>{t('连衣裙与上下装互斥，实时更新无头人台原图')}</p>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="editor-top-inputs">
          <input
            className="field-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('套装名称')}
          />
          <select
            className="field-select"
            value={scene}
            onChange={(e) => setScene(e.target.value)}
          >
            {OUTFIT_SCENES.map((sc) => (
              <option key={sc} value={sc}>
                {sc}
              </option>
            ))}
          </select>
        </div>

        <div className="editor-preview-strip">
          <div className="editor-mini-collage is-mannequin-bg">
            <OutfitCollage items={previewItems} mode="mannequin" compact />
          </div>
          <div className="editor-slot-pills">
            {categories.map((cat) => {
              const filled = previewItems.some((i) => getWardrobeItemCategory(i) === cat)
              return (
                <button
                  key={cat}
                  type="button"
                  className={`chip-btn sm ${activeSlot === cat ? 'is-active' : ''} ${
                    filled ? 'is-filled' : ''
                  }`}
                  onClick={() => setActiveSlot(cat)}
                >
                  {cat}
                  {filled ? ' ·' : ''}
                </button>
              )
            })}
          </div>
        </div>

        <div className="drawer-garment-grid is-editor">
          {activeWardrobe
            .filter((g) => getWardrobeItemCategory(g) === activeSlot)
            .map((item) => {
              const chosen = itemIds.includes(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`drawer-tile ${chosen ? 'is-chosen' : ''}`}
                  onClick={() => toggleSlotItem(item)}
                >
                  <img src={getWardrobeItemImage(item)} alt={item.currentVersion.name} />
                  <span>{item.currentVersion.name}</span>
                  {chosen && (
                    <em className="chosen-mark">
                      <Icon name="check" size={11} />
                    </em>
                  )}
                </button>
              )
            })}
        </div>

        <div className="sheet-actions">
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn-obsidian"
            disabled={saving || previewItems.length === 0}
            onClick={() => void handleSave()}
          >
            {saving
              ? t('正在保存…')
              : t('保存套装（{n} 件）', { n: previewItems.length })}
          </button>
        </div>
      </div>
    </div>
  )
}
