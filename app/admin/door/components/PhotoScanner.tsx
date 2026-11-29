'use client'

import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useLanguage } from '@/lib/hooks/useLanguage'

/** Long side the photo is scaled to before decoding: enough for a QR filling a tenth of the frame. */
const MAX_SIDE = 1600

/** createImageBitmap reads a Blob from iOS 15; older Safari goes through an <img>. */
async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(file)
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Reads a pass QR from a photo (2611-DEV-816). On an iPhone the file input opens
 * the built-in camera directly: no permission prompt and no getUserMedia, so it
 * also works in in-app browsers and after the live camera was refused.
 */
export function PhotoScanner({ disabled, onScan, className, style, children }: {
  disabled: boolean
  onScan: (text: string) => void
  className: string
  style: CSSProperties
  children: ReactNode
}) {
  const { t } = useLanguage()
  const input = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [failed, setFailed] = useState(false)

  const read = async (file: File) => {
    setReading(true)
    setFailed(false)
    try {
      const { default: QrScanner } = await import('qr-scanner')
      const image = await decode(file)
      const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(image.width * scale)
      canvas.height = Math.round(image.height * scale)
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
      if ('close' in image) image.close()
      const full = { x: 0, y: 0, width: canvas.width, height: canvas.height, downScaledWidth: canvas.width, downScaledHeight: canvas.height }
      const result = await QrScanner.scanImage(canvas, { scanRegion: full, returnDetailedScanResult: true })
      onScan(result.data)
    } catch {
      setFailed(true)
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="space-y-2">
      <button type="button" disabled={disabled || reading} onClick={() => input.current?.click()} className={className} style={style}>
        {children}
      </button>
      <input ref={input} type="file" accept="image/*" capture="environment" hidden data-testid="door-photo"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void read(file)
        }} />
      {failed && <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.door.photoFailed')}</p>}
    </div>
  )
}
