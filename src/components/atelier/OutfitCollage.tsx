import React from 'react'
import { getWardrobeItemCategory, getWardrobeItemImage } from '@/lib/composeRules'
import type { WardrobeItem } from '@/types/wardrobe'

export interface BoardTransform {
  x: number
  y: number
  scale: number
  rotate: number
  z: number
}

export type CollageMode = 'mannequin' | 'magazine' | 'board'

/**
 * Original Headless Ghost-Mannequin Silhouette Engine:
 * Aligns garments vertically along natural human proportions (hat/necklace at crown/collar,
 * innerwear + top + draped outerwear at torso, waist-matched bottoms or centered dress,
 * bag at wrist/hip, shoes grounded at base) — authentic outfit preview BEFORE AI try-on.
 */
export function computeMannequinLayout(items: WardrobeItem[]): Record<string, BoardTransform> {
  const result: Record<string, BoardTransform> = {}
  const byCat = new Map<string, WardrobeItem[]>()
  items.forEach((item) => {
    const cat = getWardrobeItemCategory(item)
    const list = byCat.get(cat) || []
    list.push(item)
    byCat.set(cat, list)
  })

  const hasHat = (byCat.get('帽子') || []).length > 0
  const hasOuter = (byCat.get('外套') || []).length > 0
  const hasInner = (byCat.get('内搭') || []).length > 0
  const hasTop = (byCat.get('上衣') || []).length > 0
  const hasDress = (byCat.get('连衣裙') || []).length > 0
  const hasBottom = (byCat.get('下装') || []).length > 0

  const topOffsetY = hasHat ? 13 : 7

  // Hat centered at crown
  ;(byCat.get('帽子') || []).forEach((item) => {
    result[item.id] = { x: 38, y: 2, scale: 24, rotate: -3, z: 9 }
  })

  // Necklace / accessories at collarbone
  ;(byCat.get('配饰') || []).forEach((item, idx) => {
    result[item.id] = {
      x: 41 + idx * 4,
      y: hasHat ? 9 : 3,
      scale: 17,
      rotate: 0,
      z: 10,
    }
  })

  // Inner layer (blouse / shirt peeking under vest or outerwear)
  ;(byCat.get('内搭') || []).forEach((item) => {
    result[item.id] = {
      x: hasOuter ? 28 : 26,
      y: topOffsetY,
      scale: 44,
      rotate: 0,
      z: 4,
    }
  })

  // Main top (centered on torso; if layered over innerwear, sits slightly higher/centered on top)
  ;(byCat.get('上衣') || []).forEach((item, idx) => {
    if (hasInner) {
      result[item.id] = {
        x: 31,
        y: topOffsetY + 3,
        scale: 38,
        rotate: 0,
        z: 6 + idx,
      }
    } else if (hasOuter) {
      result[item.id] = {
        x: 30,
        y: topOffsetY + 1,
        scale: 42,
        rotate: 0,
        z: 5 + idx,
      }
    } else {
      result[item.id] = {
        x: 26,
        y: topOffsetY,
        scale: 48,
        rotate: 0,
        z: 5 + idx,
      }
    }
  })

  // Outerwear — draped cleanly over left/right shoulder framing torso like a ghost mannequin
  ;(byCat.get('外套') || []).forEach((item, idx) => {
    const framedWithCore = hasTop || hasInner || hasDress
    result[item.id] = {
      x: framedWithCore ? 15 : 24,
      y: topOffsetY - 1 + idx * 3,
      scale: framedWithCore ? 45 : 49,
      rotate: framedWithCore ? -3 : 0,
      z: 7 + idx,
    }
  })

  // Dress — tall centerpiece
  ;(byCat.get('连衣裙') || []).forEach((item) => {
    result[item.id] = {
      x: hasOuter ? 31 : 27,
      y: topOffsetY + 2,
      scale: 43,
      rotate: 0,
      z: 5,
    }
  })

  // Bottoms — waist-aligned directly beneath top
  ;(byCat.get('下装') || []).forEach((item) => {
    result[item.id] = {
      x: 28,
      y: topOffsetY + 26,
      scale: 42,
      rotate: 0,
      z: 3,
    }
  })

  // Socks / hosiery right above shoes if present
  ;(byCat.get('袜饰') || []).forEach((item) => {
    result[item.id] = {
      x: 39,
      y: 63,
      scale: 22,
      rotate: 0,
      z: 4,
    }
  })

  // Bag floating cleanly at right wrist / hip position
  ;(byCat.get('包袋') || []).forEach((item) => {
    result[item.id] = {
      x: 64,
      y: hasBottom || hasDress ? 42 : 34,
      scale: 27,
      rotate: 3,
      z: 8,
    }
  })

  // Shoes centered neatly at base
  ;(byCat.get('鞋履') || []).forEach((item) => {
    result[item.id] = {
      x: 36,
      y: 72,
      scale: 26,
      rotate: 0,
      z: 6,
    }
  })

  // Any custom / extra categories float cleanly on the right-upper editorial margin
  const known = new Set(['帽子', '配饰', '内搭', '上衣', '外套', '连衣裙', '下装', '袜饰', '包袋', '鞋履'])
  let extraIdx = 0
  items.forEach((item) => {
    const cat = getWardrobeItemCategory(item)
    if (!known.has(cat)) {
      result[item.id] = {
        x: 65,
        y: 16 + extraIdx * 18,
        scale: 25,
        rotate: 3,
        z: 9,
      }
      extraIdx += 1
    }
  })

  return result
}

/**
 * Magazine editorial flatlay spread (alternative spacious spread layout)
 */
export function computeMagazineLayout(items: WardrobeItem[]): Record<string, BoardTransform> {
  const result: Record<string, BoardTransform> = {}
  const byCat = new Map<string, WardrobeItem[]>()
  items.forEach((item) => {
    const cat = getWardrobeItemCategory(item)
    const list = byCat.get(cat) || []
    list.push(item)
    byCat.set(cat, list)
  })
  const hasOuter = (byCat.get('外套') || []).length > 0
  const hasTop = (byCat.get('上衣') || []).length > 0 || (byCat.get('内搭') || []).length > 0
  const hasDress = (byCat.get('连衣裙') || []).length > 0

  ;(byCat.get('内搭') || []).forEach((item) => {
    result[item.id] = { x: 10, y: 7, scale: 40, rotate: -2, z: 3 }
  })
  ;(byCat.get('上衣') || []).forEach((item, idx) => {
    result[item.id] = {
      x: hasOuter ? 12 + idx * 10 : 18 + idx * 10,
      y: 7 + idx * 3,
      scale: hasOuter ? 41 : 44,
      rotate: hasOuter ? -2 : 0,
      z: 4 + idx,
    }
  })
  ;(byCat.get('外套') || []).forEach((item, idx) => {
    result[item.id] = {
      x: hasTop || hasDress ? 44 : 24,
      y: 8 + idx * 4,
      scale: 44,
      rotate: 2,
      z: 5 + idx,
    }
  })
  ;(byCat.get('连衣裙') || []).forEach((item) => {
    result[item.id] = { x: hasOuter ? 12 : 22, y: 8, scale: 45, rotate: -1, z: 4 }
  })
  ;(byCat.get('下装') || []).forEach((item) => {
    result[item.id] = { x: 14, y: 42, scale: 44, rotate: 0, z: 2 }
  })
  ;(byCat.get('包袋') || []).forEach((item) => {
    result[item.id] = { x: 56, y: 41, scale: 32, rotate: 2, z: 7 }
  })
  ;(byCat.get('鞋履') || []).forEach((item) => {
    result[item.id] = { x: 48, y: 66, scale: 29, rotate: -2, z: 8 }
  })
  ;(byCat.get('帽子') || []).forEach((item) => {
    result[item.id] = { x: 60, y: 4, scale: 24, rotate: 4, z: 9 }
  })
  ;(byCat.get('配饰') || []).forEach((item) => {
    result[item.id] = { x: 7, y: 48, scale: 20, rotate: -3, z: 9 }
  })

  items.forEach((item) => {
    if (!result[item.id]) {
      result[item.id] = { x: 62, y: 24, scale: 26, rotate: 0, z: 6 }
    }
  })
  return result
}

interface OutfitCollageProps {
  items: WardrobeItem[]
  mode?: CollageMode
  compact?: boolean
  boardTransforms?: Record<string, BoardTransform>
  activeId?: string | null
  lockedIds?: string[]
  onSelectItem?: (item: WardrobeItem) => void
  onPointerDownItem?: (
    e: React.PointerEvent<HTMLDivElement>,
    item: WardrobeItem,
    transform: BoardTransform,
  ) => void
  onPointerMoveItem?: (
    e: React.PointerEvent<HTMLDivElement>,
    item: WardrobeItem,
  ) => void
  onPointerUpItem?: () => void
  onRemoveItem?: (item: WardrobeItem) => void
  onRotateItem?: (item: WardrobeItem) => void
  draggingId?: string | null
}

export function OutfitCollage({
  items,
  mode = 'mannequin',
  compact = false,
  boardTransforms,
  activeId,
  lockedIds = [],
  onSelectItem,
  onPointerDownItem,
  onPointerMoveItem,
  onPointerUpItem,
  onRemoveItem,
  onRotateItem,
  draggingId,
}: OutfitCollageProps) {
  const autoLayout =
    mode === 'magazine'
      ? computeMagazineLayout(items)
      : computeMannequinLayout(items)

  return (
    <div
      className={`magazine-stage ${compact ? 'is-compact' : ''} ${
        mode === 'board' ? 'is-board' : ''
      } ${mode === 'mannequin' ? 'is-mannequin' : ''}`}
    >
      <div className="mannequin-frame">
        {mode === 'board' && draggingId && (
          <>
            <div className="board-guide-v" aria-hidden="true" />
            <div className="board-guide-h" aria-hidden="true" />
          </>
        )}
        {items.map((item) => {
          const fallback = autoLayout[item.id] || {
            x: 26,
            y: 26,
            scale: 36,
            rotate: 0,
            z: 4,
          }
          const transform =
            mode === 'board' && boardTransforms?.[item.id]
              ? boardTransforms[item.id]
              : fallback
          const isActive = activeId === item.id
          const isDragging = draggingId === item.id
          const isLocked = lockedIds.includes(item.id)
          const imgSrc = getWardrobeItemImage(item)

          if (compact) {
            return (
              <img
                key={item.id}
                src={imgSrc}
                alt={item.currentVersion.name}
                draggable={false}
                className="magazine-cutout-static"
                style={{
                  left: `${transform.x}%`,
                  top: `${transform.y}%`,
                  width: `${transform.scale}%`,
                  transform: `rotate(${transform.rotate}deg)`,
                  zIndex: transform.z,
                }}
              />
            )
          }

          return (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              className={`magazine-cutout ${isActive ? 'is-active' : ''} ${
                isDragging ? 'is-dragging' : ''
              }`}
              style={{
                left: `${transform.x}%`,
                top: `${transform.y}%`,
                width: `${transform.scale}%`,
                transform: `rotate(${transform.rotate}deg)`,
                zIndex: isDragging ? 40 : isActive ? 30 : transform.z,
              }}
              onClick={(e) => {
                e.stopPropagation()
                onSelectItem?.(item)
              }}
              onPointerDown={(e) => onPointerDownItem?.(e, item, transform)}
              onPointerMove={(e) => onPointerMoveItem?.(e, item)}
              onPointerUp={() => onPointerUpItem?.()}
              aria-label={`${item.currentVersion.name}（${getWardrobeItemCategory(item)}）`}
            >
              <img src={imgSrc} alt={item.currentVersion.name} draggable={false} />
              {isLocked && <span className="cutout-lock-dot" title="已锁定" />}
              {isActive && mode === 'board' && (
                <>
                  <button
                    type="button"
                    className="cutout-handle is-remove"
                    title="移出画板"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      onRemoveItem?.(item)
                    }}
                  >
                    ×
                  </button>
                  <button
                    type="button"
                    className="cutout-handle is-rotate"
                    title="旋转角度"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      onRotateItem?.(item)
                    }}
                  >
                    ↻
                  </button>
                </>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
