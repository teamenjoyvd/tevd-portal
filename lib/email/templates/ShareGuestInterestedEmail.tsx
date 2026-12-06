import { Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'

// 2607-DEV-593: the guest pressed "Interested in joining?" on the join page.
// Joining needs ABO verification through a sponsor, so the sharer follows up.

type Lang = 'en' | 'bg'

type Props = {
  sharerName: string
  guestName:  string
  eventTitle: string
  lang?: Lang
}

const COPY: Record<Lang, {
  title: string
  preview: (guestName: string) => string
  hi: (name: string) => string
  after: string
  body: (guestName: string) => React.ReactNode
  footer: string
}> = {
  en: {
    title: 'Interested in joining',
    preview: guestName => `${guestName} would like to know more about joining`,
    hi: name => `Hi ${name},`,
    after: 'After the meeting you invited them to:',
    body: guestName => (
      <>
        <strong>{guestName}</strong> said they are interested in joining the club and would like to hear from you.
      </>
    ),
    footer: 'Reach out to them directly; the portal has passed on nothing else.',
  },
  bg: {
    title: 'Интерес към присъединяване',
    preview: guestName => `${guestName} иска да научи повече за присъединяването`,
    hi: name => `Здравейте, ${name},`,
    after: 'След срещата, на която го поканихте:',
    body: guestName => (
      <>
        <strong>{guestName}</strong> заяви интерес да се присъедини към клуба и би искал(а) да се свържете.
      </>
    ),
    footer: 'Свържете се директно; порталът не е предал нищо друго.',
  },
}

export function ShareGuestInterestedEmail({ sharerName, guestName, eventTitle, lang = 'en' }: Props) {
  const c = COPY[lang]
  return (
    <EmailShell preview={c.preview(guestName)} title={c.title} lang={lang}>
      <Section style={bodyPadding}>
        <Text style={{ fontSize: 15, color: '#111827', margin: '0 0 16px' }}>
          {c.hi(sharerName)}
        </Text>
        <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>
          {c.after}
        </Text>
        <Text style={{ ...labelStyle, fontSize: 13, margin: '0 0 16px' }}>
          {eventTitle}
        </Text>
        <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 24px' }}>
          {c.body(guestName)}
        </Text>
        <Text style={{ fontSize: 13, color: '#6b7280', margin: 0 }}>
          {c.footer}
        </Text>
      </Section>
    </EmailShell>
  )
}
