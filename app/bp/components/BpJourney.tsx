'use client'

import { useEffect } from 'react'

type Step = 'opened' | 'form_started' | 'join_pressed' | 'page_error'

/** The step goes in the query with no body: a closed tab cannot cut a body off mid-read. */
function send(step: Record<string, string | null | undefined>) {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(step)) if (v) q.set(k, v)
  const url = `/api/bp/step?${q}`
  const sent = typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(url)
  if (!sent) void fetch(url, { method: 'POST', keepalive: true }).catch(() => {})
}

/**
 * 2612-DEV-1028 (ADR-024): reports this page's steps to the journey log —
 * opened, the form started, Join pressed, and page errors by kind (a script
 * error, a lost connection), never their text. Stores nothing in the browser.
 */
export function BpJourney({ eventId, code }: { eventId: string | null; code: string | null }) {
  useEffect(() => {
    const step = (s: Step, error?: string) => send({ step: s, event: eventId, code, error })
    step('opened')
    let started = false
    let joined = false
    let errors = 0
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null
      if (started || !el?.closest?.('form')) return
      started = true
      step('form_started')
    }
    const onClick = (e: MouseEvent) => {
      if (joined || !(e.target as HTMLElement | null)?.closest?.('[data-bp-join] a, [data-bp-join] button')) return
      joined = true
      step('join_pressed')
    }
    const onError = (kind: string) => () => {
      if (errors++ < 5) step('page_error', kind)
    }
    const script = onError('script')
    const promise = onError('promise')
    const offline = onError('offline')
    document.addEventListener('focusin', onFocus)
    document.addEventListener('click', onClick, true)
    window.addEventListener('error', script)
    window.addEventListener('unhandledrejection', promise)
    window.addEventListener('offline', offline)
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('error', script)
      window.removeEventListener('unhandledrejection', promise)
      window.removeEventListener('offline', offline)
    }
  }, [eventId, code])
  return null
}
