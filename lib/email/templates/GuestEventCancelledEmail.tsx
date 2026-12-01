import { Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'
import { CANCEL_NOTICE_SUBJECT } from './EventCancelledNoticeEmail'

type Lang = 'en' | 'bg'

type Props = {
  guestName:  string
  eventTitle: string
}

const COPY: Record<Lang, {
  hi: (name: string) => string
  cancelledOf: string
  body: string
  footer: string
}> = {
  en: {
    hi: name => `Hi ${name},`,
    cancelledOf: 'The following event has been cancelled:',
    body: 'You no longer need to attend — no further action is needed on your part.',
    footer: 'We apologize for any inconvenience this may cause.',
  },
  bg: {
    hi: name => `Здравейте, ${name},`,
    cancelledOf: 'Следното събитие беше отменено:',
    body: 'Вече не е необходимо да присъствате — не се изисква никакво действие от ваша страна.',
    footer: 'Извиняваме се за евентуалните неудобства.',
  },
}

/** Both languages in one email, Bulgarian first: an admission records no language (2612-DEV-956). */
export function GuestEventCancelledEmail({ guestName, eventTitle }: Props) {
  return (
    <EmailShell preview={CANCEL_NOTICE_SUBJECT(eventTitle)} title="Събитието е отменено / Event cancelled" lang="bg">
      <Section style={bodyPadding}>
        {(['bg', 'en'] as const).map((lang) => {
          const c = COPY[lang]
          return (
            <React.Fragment key={lang}>
              <Text style={{ fontSize: 15, color: '#111827', margin: '16px 0 8px' }}>{c.hi(guestName)}</Text>
              <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>{c.cancelledOf}</Text>
              <Text style={{ ...labelStyle, fontSize: 13, margin: '0 0 8px' }}>{eventTitle}</Text>
              <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>{c.body}</Text>
              <Text style={{ fontSize: 13, color: '#6b7280', margin: '0 0 16px' }}>{c.footer}</Text>
            </React.Fragment>
          )
        })}
      </Section>
    </EmailShell>
  )
}
