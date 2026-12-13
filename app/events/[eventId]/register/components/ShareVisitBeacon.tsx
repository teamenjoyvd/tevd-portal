'use client'

import { useEffect } from 'react'

/**
 * 2612-DEV-921: tells the server this invite link was opened by a browser that
 * runs scripts, so link-preview bots don't count. Fires once per page view and
 * stores nothing in the browser.
 */
export function ShareVisitBeacon({ token, bp }: { token?: string; bp?: string }) {
  useEffect(() => {
    // 2612-DEV-1027: a member's personal /bp link counts the same way.
    const body = JSON.stringify(bp !== undefined ? { bp } : { token })
    const url = '/api/share-links/visit'
    const sent =
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))
    if (!sent) void fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => {})
  }, [token, bp])
  return null
}
