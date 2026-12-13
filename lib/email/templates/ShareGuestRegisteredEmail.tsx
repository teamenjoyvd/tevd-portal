import { Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'
import { ordinal } from '@/lib/bp-return'

type Lang = 'en' | 'bg'

type Props = {
  sharerName: string
  guestName:  string
  eventTitle: string
  lang?: Lang
  /** 2612-DEV-1029: which time this is in the series, from the 2nd; absent for a first time. */
  returnNth?: number | null
}

const COPY: Record<Lang, {
  title: string
  preview: (guestName: string, eventTitle: string) => string
  hi: (name: string) => string
  registeredFor: string
  body: (guestName: string) => React.ReactNode
  footer: string
  back: (guestName: string, nth: string) => string
}> = {
  en: {
    title: 'Guest Registered',
    preview: (guestName, eventTitle) => `${guestName} registered for ${eventTitle}`,
    hi: name => `Hi ${name},`,
    registeredFor: 'Your guest has registered for:',
    body: guestName => (
      <>
        <strong>{guestName}</strong> signed up through your share link and will receive
        a personal access link via email.
      </>
    ),
    footer: 'You can view the full history of your shared events from your Profile page.',
    back: (guestName, nth) => `${guestName} is coming back: this is their ${nth} time.`,
  },
  bg: {
    title: 'Регистриран гост',
    preview: (guestName, eventTitle) => `${guestName} се регистрира за ${eventTitle}`,
    hi: name => `Здравейте, ${name},`,
    registeredFor: 'Вашият гост се регистрира за:',
    body: guestName => (
      <>
        <strong>{guestName}</strong> се регистрира чрез вашата връзка за споделяне и ще получи
        лична връзка за достъп по имейл.
      </>
    ),
    footer: 'Можете да видите пълната история на споделените от вас събития в страницата Профил.',
    back: (guestName, nth) => `${guestName} се връща: това е ${nth} път.`,
  },
}

/** The subject; a guest back for the series again says so first (2612-DEV-1029). */
export function registeredSubject(lang: Lang, guestName: string, eventTitle: string, returnNth: number | null = null): string {
  const back = returnNth !== null && returnNth > 1
  return lang === 'bg'
    ? `${guestName} ${back ? 'отново се' : 'се'} регистрира за ${eventTitle}`
    : `${guestName} ${back ? 'is back for' : 'registered for'} ${eventTitle}`
}

export function ShareGuestRegisteredEmail({ sharerName, guestName, eventTitle, lang = 'en', returnNth = null }: Props) {
  const c = COPY[lang]
  return (
    <EmailShell preview={c.preview(guestName, eventTitle)} title={c.title} lang={lang}>
      <Section style={bodyPadding}>
        <Text style={{ fontSize: 15, color: '#111827', margin: '0 0 16px' }}>
          {c.hi(sharerName)}
        </Text>
        <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>
          {c.registeredFor}
        </Text>
        <Text style={{ ...labelStyle, fontSize: 13, margin: '0 0 16px' }}>
          {eventTitle}
        </Text>
        <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 24px' }}>
          {c.body(guestName)}
        </Text>
        {returnNth !== null && returnNth > 1 && (
          <Text style={{ fontSize: 15, color: '#111827', fontWeight: 600, margin: '0 0 24px' }}>
            {c.back(guestName, ordinal(returnNth, lang))}
          </Text>
        )}
        <Text style={{ fontSize: 13, color: '#6b7280', margin: 0 }}>
          {c.footer}
        </Text>
      </Section>
    </EmailShell>
  )
}
