import { describe, expect, it } from 'vitest'
import * as React from 'react'
import { renderEmailTemplate } from './render'
import { ShareGuestRegisteredEmail, registeredSubject } from './ShareGuestRegisteredEmail'

const html = (returnNth: number | null, lang: 'en' | 'bg' = 'en') =>
  renderEmailTemplate(React.createElement(ShareGuestRegisteredEmail, { sharerName: 'Ann', guestName: 'Lena', eventTitle: 'BP', lang, returnNth }))

describe('ShareGuestRegisteredEmail (2612-DEV-1029)', () => {
  it('says the guest is back, and which time', async () => {
    expect(await html(3)).toContain('Lena is coming back: this is their 3rd time.')
    expect(await html(2, 'bg')).toContain('Lena се връща: това е 2-ри път.')
  })

  it('says nothing of a return the first time', async () => {
    expect(await html(null)).not.toContain('coming back')
    expect(await html(1)).not.toContain('coming back')
  })

  it('leads the subject with the return', () => {
    expect(registeredSubject('en', 'Lena', 'BP', 3)).toBe('Lena is back for BP')
    expect(registeredSubject('en', 'Lena', 'BP', null)).toBe('Lena registered for BP')
    expect(registeredSubject('bg', 'Лена', 'BP', 2)).toBe('Лена отново се регистрира за BP')
    expect(registeredSubject('bg', 'Лена', 'BP', 1)).toBe('Лена се регистрира за BP')
  })
})
