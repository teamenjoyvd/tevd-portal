import { Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'

type Lang = 'en' | 'bg'
/** In the online meeting, or through the door (2612-DEV-1058). */
export type ArrivedVia = 'online' | 'door'

type Props = {
  sharerName: string
  guestName:  string
  eventTitle: string
  via:        ArrivedVia
  lang?: Lang
}

const COPY: Record<Lang, {
  title: string
  subject: Record<ArrivedVia, (guestName: string, eventTitle: string) => string>
  hi: (name: string) => string
  body: Record<ArrivedVia, string>
  footer: string
}> = {
  en: {
    title: 'Your guest is here',
    subject: {
      online: (guestName, eventTitle) => `${guestName} joined ${eventTitle}`,
      door: (guestName, eventTitle) => `${guestName} arrived at ${eventTitle}`,
    },
    hi: name => `Hi ${name},`,
    body: { online: 'joined online.', door: 'arrived in person.' },
    footer: 'You can view attendance details from your Profile page.',
  },
  bg: {
    title: 'Вашият гост е тук',
    subject: {
      online: (guestName, eventTitle) => `${guestName} се включи онлайн: ${eventTitle}`,
      door: (guestName, eventTitle) => `${guestName} пристигна: ${eventTitle}`,
    },
    hi: name => `Здравейте, ${name},`,
    body: { online: 'се включи онлайн.', door: 'пристигна на място.' },
    footer: 'Можете да видите подробности за присъствието в страницата Профил.',
  },
}

export const attendedSubject = (lang: Lang, via: ArrivedVia, guestName: string, eventTitle: string) =>
  COPY[lang].subject[via](guestName, eventTitle)

export function ShareGuestAttendedEmail({ sharerName, guestName, eventTitle, via, lang = 'en' }: Props) {
  const c = COPY[lang]
  return (
    <EmailShell preview={c.subject[via](guestName, eventTitle)} title={c.title} lang={lang}>
      <Section style={bodyPadding}>
        <Text style={{ fontSize: 15, color: '#111827', margin: '0 0 16px' }}>
          {c.hi(sharerName)}
        </Text>
        <Text style={{ ...labelStyle, fontSize: 13, margin: '0 0 16px' }}>
          {eventTitle}
        </Text>
        <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 24px' }}>
          <strong>{guestName}</strong> {c.body[via]}
        </Text>
        <Text style={{ fontSize: 13, color: '#6b7280', margin: 0 }}>
          {c.footer}
        </Text>
      </Section>
    </EmailShell>
  )
}
