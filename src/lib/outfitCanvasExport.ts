import { uploadAsset } from '@/api/wardrobe'
import {
  type BoardTransform,
  type CollageMode,
  computeMagazineLayout,
  computeMannequinLayout,
} from '@/components/atelier/OutfitCollage'
import { getWardrobeItemImage } from '@/lib/composeRules'
import type { WardrobeAssetSummary, WardrobeItem } from '@/types/wardrobe'

export const OUTFIT_EXPORT_WIDTH = 1024
export const OUTFIT_EXPORT_HEIGHT = 1280
export const OUTFIT_EXPORT_BG = '#f3f2ee'

export interface ExportPlacement {
  item: WardrobeItem
  imageUrl: string
  xPx: number
  yPx: number
  widthPx: number
  rotateDeg: number
  z: number
}

export function computeExportPlacements(
  items: WardrobeItem[],
  options: {
    mode?: CollageMode
    boardTransforms?: Record<string, BoardTransform>
    canvasWidth?: number
    canvasHeight?: number
  } = {},
): ExportPlacement[] {
  const mode = options.mode ?? 'mannequin'
  const canvasWidth = options.canvasWidth ?? OUTFIT_EXPORT_WIDTH
  const canvasHeight = options.canvasHeight ?? OUTFIT_EXPORT_HEIGHT
  const autoLayout =
    mode === 'magazine'
      ? computeMagazineLayout(items)
      : computeMannequinLayout(items)

  return items
    .map((item) => {
      const transform =
        mode === 'board' && options.boardTransforms?.[item.id]
          ? options.boardTransforms[item.id]
          : (autoLayout[item.id] ?? { x: 26, y: 26, scale: 36, rotate: 0, z: 4 })
      return {
        item,
        imageUrl: getWardrobeItemImage(item),
        xPx: (transform.x / 100) * canvasWidth,
        yPx: (transform.y / 100) * canvasHeight,
        widthPx: (transform.scale / 100) * canvasWidth,
        rotateDeg: transform.rotate,
        z: transform.z,
      }
    })
    .sort((a, b) => a.z - b.z)
}

async function loadImageForCanvas(url: string): Promise<HTMLImageElement> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`加载衣物图片失败（HTTP ${response.status}）`)
  }
  const blob = await response.blob()
  const objectUrl = URL.createObjectURL(blob)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('无法解码衣物图片'))
    }
    img.src = objectUrl
  })
}

export async function renderOutfitCanvasBlob(
  items: WardrobeItem[],
  options: {
    mode?: CollageMode
    boardTransforms?: Record<string, BoardTransform>
  } = {},
): Promise<Blob> {
  if (items.length === 0) {
    throw new Error('请至少选择 1 件衣物后再合成套装图')
  }
  const canvas = document.createElement('canvas')
  canvas.width = OUTFIT_EXPORT_WIDTH
  canvas.height = OUTFIT_EXPORT_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('当前浏览器不支持离屏 Canvas 渲染')
  }

  // Warm stone studio background
  ctx.fillStyle = OUTFIT_EXPORT_BG
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const placements = computeExportPlacements(items, options)
  const loadedImages = await Promise.all(
    placements.map(async (placement) => {
      try {
        const img = await loadImageForCanvas(placement.imageUrl)
        return { placement, img }
      } catch {
        return { placement, img: null }
      }
    }),
  )

  for (const { placement, img } of loadedImages) {
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) continue
    const drawW = placement.widthPx
    const drawH = (img.naturalHeight / img.naturalWidth) * drawW
    const cx = placement.xPx + drawW / 2
    const cy = placement.yPx + drawH / 2

    ctx.save()
    ctx.translate(cx, cy)
    if (placement.rotateDeg !== 0) {
      ctx.rotate((placement.rotateDeg * Math.PI) / 180)
    }
    ctx.shadowColor = 'rgba(22, 21, 19, 0.14)'
    ctx.shadowBlur = 24
    ctx.shadowOffsetY = 12
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH)
    ctx.restore()
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('导出套装合成图失败'))
        return
      }
      resolve(blob)
    }, 'image/png')
  })
}

export async function exportAndUploadOutfitComposite(
  items: WardrobeItem[],
  options: {
    mode?: CollageMode
    boardTransforms?: Record<string, BoardTransform>
    filename?: string
  } = {},
): Promise<WardrobeAssetSummary> {
  const blob = await renderOutfitCanvasBlob(items, options)
  return uploadAsset(blob, {
    kind: 'wardrobe',
    source: 'outfit_composite',
    filename: options.filename || `atelier-outfit-${Date.now()}.png`,
  })
}
