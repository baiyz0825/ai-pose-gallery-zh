import { useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'

interface CameraCaptureModalProps {
  open: boolean
  facingMode?: 'user' | 'environment'
  title?: string
  onClose: () => void
  onCapture: (file: File) => void
}

export function CameraCaptureModal({
  open,
  facingMode = 'environment',
  title,
  onClose,
  onCapture,
}: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!open) return
    let active = true
    setErrorMsg('')
    setReady(false)

    const stopStream = () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop())
        streamRef.current = null
      }
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg(t('当前浏览器环境不支持实时摄像头，请使用系统相册选图'))
      return stopStream
    }

    void navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1920 },
        },
        audio: false,
      })
      .then((stream) => {
        if (!active) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }
        setReady(true)
      })
      .catch((err) => {
        if (!active) return
        setErrorMsg(
          err instanceof Error && err.message
            ? t('无法打开摄像头：{msg}', { msg: err.message })
            : t('未能获取摄像头权限，请检查系统设置或改用图片上传'),
        )
      })

    return () => {
      active = false
      stopStream()
    }
  }, [facingMode, open])

  if (!open) return null

  const handleSnap = () => {
    const video = videoRef.current
    if (!video || !ready || video.videoWidth === 0 || video.videoHeight === 0) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    canvas.toBlob(
      (blob) => {
        if (!blob) return
        const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' })
        onCapture(file)
        onClose()
      },
      'image/jpeg',
      0.92,
    )
  }

  return (
    <div className="sheet-backdrop is-center" onClick={onClose}>
      <div className="sheet-panel import-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div>
            <h3>{title || t('实时拍照取图')}</h3>
            <p>{t('请将衣物或人脸置于画面中央后点击快门')}</p>
          </div>
          <button
            type="button"
            className="icon-circle-btn"
            onClick={onClose}
            aria-label={t('关闭')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="relative mb-3 overflow-hidden rounded-2xl border border-[var(--border)] bg-black/90">
          {errorMsg ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center p-6 text-center text-xs text-zinc-300">
              <p>{errorMsg}</p>
            </div>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="aspect-[4/3] w-full object-cover"
            />
          )}
        </div>

        <div className="sheet-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn-obsidian"
            disabled={!ready || Boolean(errorMsg)}
            onClick={handleSnap}
          >
            <Icon name="camera" size={15} />
            {t('拍照并上传')}
          </button>
        </div>
      </div>
    </div>
  )
}
