/**
 * [2608-DEV-764, 2611-DEV-828] What the Google sync may cancel and restore.
 *
 * The first two tests in each block are the bug itself: against the rule this
 * replaced ("delete every window row Google did not return") they fail.
 */
import { describe, expect, it } from 'vitest'

import { planReconciliation, type WindowRow } from './reconcile.ts'

const row = (over: Partial<WindowRow> & { id: string }): WindowRow => ({
  google_event_id: `g-${over.id}`,
  source: 'google',
  cancelled_at: null,
  cancelled_source: null,
  ...over,
})

describe('planReconciliation', () => {
  it('never puts a row Google simply did not return into the delete set', () => {
    // THE BUG. Google answered 200 with a partial list — a successful response
    // is not an inventory. The old rule read this absence as a deletion and
    // cascaded the registrations away.
    const rows = [row({ id: 'a' }), row({ id: 'b' })]

    const plan = planReconciliation(rows, new Set(['g-a']), new Set())

    expect(plan.cancelled).toEqual([])
    expect(plan.absent).toEqual([rows[1]])
  })

  it('leaves a Zoom-sourced row alone even though Google never returns it', () => {
    // 2611-DEV-774 imports Zoom sessions into calendar_events. Every one of
    // them is absent from every Google response, for good.
    const zoom = row({ id: 'z', source: 'zoom' })

    const plan = planReconciliation([zoom], new Set(), new Set())

    expect(plan.cancelled).toEqual([])
    expect(plan.absent).toEqual([])
    expect(plan.foreign).toEqual([zoom])
  })

  it('cancels only what Google explicitly marked cancelled', () => {
    const gone = row({ id: 'gone' })
    const live = row({ id: 'live' })

    // showDeleted=true means a cancelled event is still in the fetched list.
    const plan = planReconciliation(
      [gone, live],
      new Set(['g-gone', 'g-live']),
      new Set(['g-gone']),
    )

    expect(plan.cancelled).toEqual([gone])
    expect(plan.absent).toEqual([])
    expect(plan.foreign).toEqual([])
  })

  it('treats an empty Google response as zero cancellations, not a full wipe', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })]

    const plan = planReconciliation(rows, new Set(), new Set())

    expect(plan.cancelled).toEqual([])
    expect(plan.absent).toEqual(rows)
  })

  it('classifies a cancelled row as cancelled even if it is also absent', () => {
    // Defensive: a cancelled id that the fetched set somehow lacks is still an
    // explicit deletion signal, and must not be demoted to "absent".
    const gone = row({ id: 'gone' })

    const plan = planReconciliation([gone], new Set(), new Set(['g-gone']))

    expect(plan.cancelled).toEqual([gone])
    expect(plan.absent).toEqual([])
  })

  it('never reports a portal-created event as absent', () => {
    const portal = row({ id: 'p', source: 'portal' })

    expect(planReconciliation([portal], new Set(), new Set()).foreign).toEqual([
      portal,
    ])
  })
})

describe('cancel and restore (2611-DEV-828)', () => {
  const CANCELLED = '2026-11-29T08:00:00Z'

  it('sends a newly cancelled event to cancel_event, once', () => {
    const fresh = row({ id: 'fresh' })
    const already = row({ id: 'already', cancelled_at: CANCELLED, cancelled_source: 'google' })
    const ids = new Set(['g-fresh', 'g-already'])

    const plan = planReconciliation([fresh, already], ids, ids)

    expect(plan.cancelled).toEqual([fresh])
    expect(plan.restore).toEqual([])
  })

  it('restores an event Google cancelled and now returns active', () => {
    const back = row({ id: 'back', cancelled_at: CANCELLED, cancelled_source: 'google' })

    const plan = planReconciliation([back], new Set(['g-back']), new Set())

    expect(plan.restore).toEqual([back])
    expect(plan.cancelled).toEqual([])
  })

  it('never restores an event an admin or ticketing cancelled', () => {
    const admin = row({ id: 'admin', cancelled_at: CANCELLED, cancelled_source: 'admin' })
    const tickets = row({ id: 'tickets', cancelled_at: CANCELLED, cancelled_source: 'tickets' })

    const plan = planReconciliation([admin, tickets], new Set(['g-admin', 'g-tickets']), new Set())

    expect(plan.restore).toEqual([])
    expect(plan.cancelled).toEqual([])
  })

  it('neither cancels nor restores an absent row, cancelled or not', () => {
    const live = row({ id: 'live' })
    const gone = row({ id: 'gone', cancelled_at: CANCELLED, cancelled_source: 'google' })

    const plan = planReconciliation([live, gone], new Set(), new Set())

    expect(plan.cancelled).toEqual([])
    expect(plan.restore).toEqual([])
    expect(plan.absent).toEqual([live, gone])
  })

  it('never cancels or restores a row the sync does not own', () => {
    const zoom = row({ id: 'z', source: 'zoom', cancelled_at: CANCELLED, cancelled_source: 'google' })

    const plan = planReconciliation([zoom], new Set(['g-z']), new Set(['g-z']))

    expect(plan.cancelled).toEqual([])
    expect(plan.restore).toEqual([])
    expect(plan.foreign).toEqual([zoom])
  })
})
