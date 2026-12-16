import { describe, expect, it } from 'vitest'
import { buildHtmlEmail } from './email-templates.ts'

describe('buildHtmlEmail, the document expiry warning', () => {
  const html = buildHtmlEmail('<Ana>', 'Passport', 12, '2026-12-28')

  it('names the document, the date and the days left', () => {
    expect(html).toContain('Passport')
    expect(html).toContain('2026-12-28 (12 days remaining)')
  })

  it('escapes the name', () => {
    expect(html).not.toContain('<Ana>')
    expect(html).toContain('&lt;Ana&gt;')
  })
})
