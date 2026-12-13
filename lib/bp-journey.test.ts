import { describe, expect, it } from 'vitest'
import { bpFailures, bpFunnel, bpTimeline, type JourneyRow } from './bp-journey'

let id = 0
const row = (p: Partial<JourneyRow>): JourneyRow => ({
  id: ++id, at: `2026-12-14T18:${String(id).padStart(2, '0')}:00Z`, step: 'opened', result: null, error_code: null,
  lead_id: null, device_id: null, visitor_hash: null, ...p,
})
const adm = (p: Partial<{ status: string; join_clicked_at: string | null; attended_online_at: string | null; participated_minutes: number | null }> = {}) => ({
  status: 'active', join_clicked_at: null, attended_online_at: null, participated_minutes: null, ...p,
})

describe('bpFunnel (2612-DEV-1028)', () => {
  it('counts people, not page loads', () => {
    const rows = [
      row({ visitor_hash: 'a' }), row({ visitor_hash: 'a' }), row({ visitor_hash: 'b' }),
      row({ step: 'form_started', visitor_hash: 'a' }), row({ step: 'submitted', visitor_hash: 'a' }),
    ]
    expect(bpFunnel(rows, [])).toMatchObject({ opened: 2, formStarted: 1, submitted: 1, registered: 0 })
  })

  it('counts steps joined to a lead once, whichever device or day they came from', () => {
    const rows = [row({ lead_id: 'L', visitor_hash: 'a' }), row({ lead_id: 'L', visitor_hash: 'b', device_id: 'd' })]
    expect(bpFunnel(rows, []).opened).toBe(1)
  })

  it('takes registered, Join, in meeting and minutes from live admissions only', () => {
    const f = bpFunnel([], [
      adm({ join_clicked_at: 'x', attended_online_at: 'y', participated_minutes: 50 }),
      adm({ status: 'pending_zoom', join_clicked_at: 'x' }),
      adm({ status: 'cancelled', join_clicked_at: 'x', attended_online_at: 'y', participated_minutes: 90 }),
    ])
    expect(f).toMatchObject({ registered: 2, joinPressed: 2, inMeeting: 1, minutes: 50 })
  })
})

describe('bpFailures', () => {
  it('groups refusals, Zoom failures and page errors by reason, most first', () => {
    const f = bpFailures([
      row({ step: 'result', result: 'refused', error_code: 'rate_limited' }),
      row({ step: 'result', result: 'refused', error_code: 'rate_limited' }),
      row({ step: 'result', result: 'new' }),
      row({ step: 'page_error', error_code: 'offline' }),
      row({ step: 'zoom', result: 'failed', error_code: 'zoom_error' }),
      row({ step: 'zoom', result: 'ok' }),
    ])
    expect(f.map((x) => [x.reason, x.count])).toEqual([['refused:rate_limited', 2], ['page:offline', 1], ['zoom:zoom_error', 1]])
    expect(f[0].rows[0].at > f[0].rows[1].at).toBe(true)
  })
})

describe('bpTimeline', () => {
  it('puts every source in one list, oldest first', () => {
    const t = bpTimeline({
      journey: [row({ at: '2026-12-14T18:01:00Z', step: 'opened' }), row({ at: '2026-12-14T18:03:00Z', step: 'result', result: 'new' })],
      admissions: [{ ...adm({ join_clicked_at: '2026-12-14T19:01:00Z', attended_online_at: '2026-12-14T19:02:00Z', participated_minutes: 45 }),
        created_at: '2026-12-14T18:03:01Z', event_title: 'BP', zoom_ref: 'z' }],
      deliveries: [{ created_at: '2026-12-14T18:04:00Z', template: 'ticket_registered', status: 'sent', delivered_at: '2026-12-14T18:04:30Z', bounced_at: null }],
      ownerChanges: [{ changed_at: '2026-12-15T10:00:00Z', from_name: 'Ann', to_name: 'Ben', note: null }],
    })
    expect(t.map((e) => e.kind)).toEqual(['opened', 'result', 'registered', 'email', 'email_delivered', 'join_clicked', 'in_meeting', 'owner_changed'])
    expect(t.find((e) => e.kind === 'in_meeting')?.detail).toBe('45 min')
    expect(t.at(-1)?.detail).toBe('Ann → Ben')
  })
})
