export const SUPPORTED_UPLOAD_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
])

export const DEFAULT_MAX_UPLOAD_DIMENSION = 2560
export const DEFAULT_MAX_UPLOAD_BYTES = 8 * 1024 * 1024
export const MAX_RAW_UPLOAD_BYTES = 50 * 1024 * 1024

export function canUseLiveCamera(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof window !== 'undefined' &&
    Boolean(window.isSecureContext)
  )
}

export function normalizeFilenameExtension(rawName: string, mime: string): string {
  const clean = (rawName || 'image').trim() || 'image'
  const base = clean.replace(/\.[a-z0-9]{1,8}$/i, '') || 'image'
  if (mime === 'image/png') return `${base}.png`
  if (mime === 'image/webp') return `${base}.webp`
  return `${base}.jpg`
}

async function decodeImageDimensions(blob: Blob): Promise<{
  width: number
  height: number
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
  release: () => void
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      release: () => {
        try {
          bitmap.close()
        } catch {}
      },
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Image decode failed'))
      el.src = url
    })
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      release: () => URL.revokeObjectURL(url),
    }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality))
}

export async function normalizeImageForUpload(
  file: Blob | File,
  options?: {
    maxDimension?: number
    maxBytes?: number
    filename?: string
  },
): Promise<{
  blob: Blob
  filename: string
  converted: boolean
  originalBytes: number
  finalBytes: number
}> {
  const maxDimension = options?.maxDimension ?? DEFAULT_MAX_UPLOAD_DIMENSION
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES
  const rawName = options?.filename || (file instanceof File ? file.name : 'image.png')
  const rawMime = (file.type || '').trim().toLowerCase()
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime
  const originalBytes = file.size

  // Node unit-test fallback without DOM canvas
  if (typeof document === 'undefined') {
    const targetMime = SUPPORTED_UPLOAD_MIMES.has(mime) ? mime : 'image/png'
    return {
      blob: file,
      filename: normalizeFilenameExtension(rawName, targetMime),
      converted: false,
      originalBytes,
      finalBytes: file.size,
    }
  }

  let decoded: Awaited<ReturnType<typeof decodeImageDimensions>> | null = null
  try {
    decoded = await decodeImageDimensions(file)
  } catch {
    // If browser cannot decode and it's already a supported format under limit, pass through cleanly
    if (SUPPORTED_UPLOAD_MIMES.has(mime) && file.size <= maxBytes) {
      return {
        blob: file,
        filename: normalizeFilenameExtension(rawName, mime),
        converted: false,
        originalBytes,
        finalBytes: file.size,
      }
    }
    throw new Error('暂无法解析该图片格式，请尝试另存为 JPG / PNG 后上传')
  }

  try {
    const { width, height } = decoded
    const needsResize = width > maxDimension || height > maxDimension
    const supportedAndUnderLimit = SUPPORTED_UPLOAD_MIMES.has(mime) && file.size <= maxBytes && !needsResize
    if (supportedAndUnderLimit) {
      return {
        blob: file,
        filename: normalizeFilenameExtension(rawName, mime),
        converted: false,
        originalBytes,
        finalBytes: file.size,
      }
    }

    const renderScaledCanvas = (dimLimit: number): HTMLCanvasElement => {
      const needScale = width > dimLimit || height > dimLimit
      const scale = needScale ? Math.min(dimLimit / Math.max(1, width), dimLimit / Math.max(1, height)) : 1
      const targetW = Math.max(1, Math.round(width * scale))
      const targetH = Math.max(1, Math.round(height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetW
      canvas.height = targetH
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        throw new Error('浏览器画布初始化失败')
      }
      decoded!.draw(ctx, targetW, targetH)
      return canvas
    }

    const primaryCanvas = renderScaledCanvas(maxDimension)

    // Keep alpha channel for PNG if result fits size limit; otherwise convert to JPEG
    if (mime === 'image/png') {
      const pngBlob = await canvasToBlob(primaryCanvas, 'image/png')
      if (pngBlob && pngBlob.size <= maxBytes) {
        return {
          blob: pngBlob,
          filename: normalizeFilenameExtension(rawName, 'image/png'),
          converted: true,
          originalBytes,
          finalBytes: pngBlob.size,
        }
      }
    }

    const compressionPasses: Array<{ dim: number; qualities: number[]; reusePrimary?: boolean }> = [
      { dim: maxDimension, qualities: [0.9, 0.8, 0.7], reusePrimary: true },
      { dim: Math.min(maxDimension, 1920), qualities: [0.82, 0.72] },
      { dim: Math.min(maxDimension, 1440), qualities: [0.75, 0.65] },
    ]

    let bestBlob: Blob | null = null
    for (const pass of compressionPasses) {
      const canvas = pass.reusePrimary ? primaryCanvas : renderScaledCanvas(pass.dim)
      for (const quality of pass.qualities) {
        const candidate = await canvasToBlob(canvas, 'image/jpeg', quality)
        if (!candidate) continue
        if (!bestBlob || candidate.size < bestBlob.size) {
          bestBlob = candidate
        }
        if (candidate.size <= maxBytes) {
          return {
            blob: candidate,
            filename: normalizeFilenameExtension(rawName, 'image/jpeg'),
            converted: true,
            originalBytes,
            finalBytes: candidate.size,
          }
        }
      }
    }

    if (!bestBlob) {
      throw new Error('图片压缩转换失败')
    }
    return {
      blob: bestBlob,
      filename: normalizeFilenameExtension(rawName, 'image/jpeg'),
      converted: true,
      originalBytes,
      finalBytes: bestBlob.size,
    }
  } finally {
    decoded?.release()
  }
}
