'use client'

import { useState, useTransition } from 'react'
import { Switch } from '@/components/ui/switch'
import { setShowCancelledEvents } from '@/app/admin/actions/site-settings'

/** 2612-DEV-968: site-wide display settings. */
export function SystemTab({ showCancelled }: { showCancelled: boolean }) {
  const [on, setOn] = useState(showCancelled)
  const [failed, setFailed] = useState(false)
  const [pending, startTransition] = useTransition()

  function change(next: boolean) {
    const before = on
    setOn(next)
    setFailed(false)
    startTransition(async () => {
      const { ok } = await setShowCancelledEvents(next)
      if (!ok) {
        setOn(before)
        setFailed(true)
      }
    })
  }

  return (
    <div className="rounded-container border p-4" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}>
      <h2 className="text-sm font-semibold mb-3" style={{ color: 'var(--text-secondary)' }}>CALENDAR</h2>
      <div className="flex items-start justify-between gap-4 py-2">
        <label htmlFor="show-cancelled" className="min-w-0">
          <span className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Show cancelled events to members and guests</span>
          <span className="block text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
            On: a cancelled event stays on the calendar, struck through, until it ends. Off: it disappears for everyone but admins.
          </span>
        </label>
        <Switch id="show-cancelled" checked={on} onCheckedChange={change} disabled={pending} className="shrink-0" />
      </div>
      {failed && (
        <p role="alert" className="text-xs mt-2" style={{ color: 'var(--status-alert-fg)' }}>Could not save. Try again.</p>
      )}
    </div>
  )
}
