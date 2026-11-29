import { describe, expect, it } from 'vitest'
import * as app from './session-match'
import * as deno from '../../../supabase/functions/_shared/zoom-session-match'

/** 2611-DEV-851 — one calendar event per Zoom session. Both copies must agree. */
const START = '2026-12-01T17:00:00.000Z'
const zoom = { title: 'Tuesday Training', start_time: START, zoom_event_ref: '81234567890' }
const google = (over: Partial<app.GoogleSide> = {}): app.GoogleSide => ({
  title: 'Something else',
  start_time: START,
  meeting_url: null,
  description: null,
  location: null,
  ...over,
})

describe.each([
  ['app', app],
  ['edge function', deno as unknown as typeof app],
])('sameZoomSession (%s)', (_name, m) => {
  it.each([
    ['same title, any case and spacing', google({ title: '  tuesday   TRAINING ' }), true],
    ['id in the join link', google({ meeting_url: 'https://us06web.zoom.us/j/81234567890?pwd=x' }), true],
    ['id spaced in the description', google({ description: 'Webinar ID: 812 3456 7890\nPasscode: 123456' }), true],
    ['same start, other title, no id', google(), false],
    ['id inside a longer number', google({ description: 'ref 9812345678901' }), false],
    ['same title, other start', google({ title: 'Tuesday Training', start_time: '2026-12-01T17:30:00.000Z' }), false],
    ['same instant written with an offset', google({ title: 'Tuesday Training', start_time: '2026-12-01T19:00:00+02:00' }), true],
  ])('%s', (_label, g, expected) => {
    expect(m.sameZoomSession(g, zoom)).toBe(expected)
  })

  it('takes a match only when exactly one candidate fits', () => {
    expect(m.uniqueMatch([1, 2, 3], (n) => n === 2)).toBe(2)
    expect(m.uniqueMatch([1, 2, 2], (n) => n === 2)).toBeNull()
    expect(m.uniqueMatch([1], (n) => n === 2)).toBeNull()
  })
})
