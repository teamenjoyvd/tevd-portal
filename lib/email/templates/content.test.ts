import * as React from 'react'
import { describe, expect, it } from 'vitest'
import { EventRoleRequestEmail } from './EventRoleRequestEmail'
import { ShareGuestAttendedEmail, attendedSubject } from './ShareGuestAttendedEmail'
import { WelcomeEmail } from './WelcomeEmail'
import { renderEmailTemplate } from './render'

// 2612-DEV-1058: what these emails say must be true for the person reading them.
// React puts comment markers between text parts.
const text = async (el: React.ReactElement) => (await renderEmailTemplate(el)).replaceAll('<!-- -->', '')

describe('welcome', () => {
  it("opens the portal's own address", async () => {
    const html = await text(React.createElement(WelcomeEmail, { firstName: 'Ann', baseUrl: 'https://portal.example' }))
    expect(html).toContain('href="https://portal.example/profile"')
    expect(html).not.toContain('tevd.app')
  })
})

describe('guest arrived', () => {
  const props = { sharerName: 'Ivan', guestName: 'Ann', eventTitle: 'Meeting' }

  it.each([
    ['en', 'online', 'joined online', 'Ann joined Meeting'],
    ['en', 'door', 'arrived in person', 'Ann arrived at Meeting'],
    ['bg', 'online', 'се включи онлайн', 'Ann се включи онлайн: Meeting'],
    ['bg', 'door', 'пристигна на място', 'Ann пристигна: Meeting'],
  ] as const)('%s, %s', async (lang, via, body, subject) => {
    const html = await text(React.createElement(ShareGuestAttendedEmail, { ...props, lang, via }))
    expect(html).toContain(body)
    expect(attendedSubject(lang, via, 'Ann', 'Meeting')).toBe(subject)
    if (via === 'door') expect(html).not.toMatch(/link|online|връзка|онлайн/)
  })
})

describe('role cancelled', () => {
  const props = { firstName: 'Ann', eventTitle: 'Meeting', eventDate: '22.12.2026', roleLabel: 'HOST', status: 'cancelled' as const }

  it('says the place went with the role, only when it did', async () => {
    const ended = await text(React.createElement(EventRoleRequestEmail, { ...props, placeEnded: true }))
    expect(ended).toContain('has ended too')
    const kept = await text(React.createElement(EventRoleRequestEmail, props))
    expect(kept).not.toContain('has ended too')
    for (const html of [ended, kept]) expect(html).not.toContain('still expected to attend')
  })
})
