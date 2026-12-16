'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * An email in its own document, so the portal's styles don't reach it. The
 * sandbox runs no scripts and follows no links; same-origin is only for
 * measuring the height.
 */
export function EmailFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(480)

  const measure = useCallback(() => {
    const body = ref.current?.contentDocument?.body
    if (body) setHeight(body.offsetHeight)
  }, [])

  // The frame can finish loading before React attaches onLoad, and its text rewraps with its width.
  useEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure, html])

  return (
    <iframe
      ref={ref}
      srcDoc={html}
      title={title}
      sandbox="allow-same-origin"
      tabIndex={-1}
      onLoad={measure}
      className="block w-full rounded-container border border-border-default pointer-events-none"
      style={{ height }}
    />
  )
}
