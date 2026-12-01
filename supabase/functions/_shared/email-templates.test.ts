import { describe, expect, it } from 'vitest'
import { buildReminderEmail, REMINDER_SUBJECT } from './email-templates.ts'

describe('buildReminderEmail (2612-DEV-956)', () => {
  const html = buildReminderEmail('<Ana>', 'Training & Q&A', 60, '2026-12-03T17:00:00Z', 'https://zoom.us/w/1')

  it('carries both languages, Bulgarian first', () => {
    const bg = html.indexOf('lang="bg"', html.indexOf('<body'))
    const en = html.indexOf('lang="en"')
    expect(bg).toBeGreaterThan(-1)
    expect(en).toBeGreaterThan(bg)
    expect(html).toContain('Join')
  })

  it('shows the start time in Sofia time in each language', () => {
    // 17:00 UTC is 19:00 in Sofia in December.
    expect(html.match(/19:00/g)?.length).toBe(2)
  })

  it('escapes the name and title', () => {
    expect(html).not.toContain('<Ana>')
    expect(html).toContain('&lt;Ana&gt;')
    expect(html).toContain('Training &amp; Q&amp;A')
  })

  it('drops a meeting link that is not http(s)', () => {
    const bad = buildReminderEmail('Ana', 'T', 60, '2026-12-03T17:00:00Z', 'javascript:alert(1)')
    expect(bad).not.toContain('javascript:')
  })

  it('has a bilingual subject', () => {
    expect(REMINDER_SUBJECT).toContain('Напомняне')
    expect(REMINDER_SUBJECT).toContain('Reminder')
  })
})
