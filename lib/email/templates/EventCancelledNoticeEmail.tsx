import { Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'

/**
 * 2611-DEV-826: the cancellation notice for a role holder or a ticket holder.
 * Both languages in one email: neither a role request nor a pass records one.
 * - role: you were booked for a role at this event.
 * - ticket_extended: a series pass, now valid 7 days longer.
 * - ticket_contact: a ticket for this event alone; the team will be in touch.
 */
export type CancelNoticeVariant = 'role' | 'ticket_extended' | 'ticket_contact'

type Props = { name: string; eventTitle: string; eventDateLabel: string; variant: CancelNoticeVariant }

const COPY = {
  bg: {
    hi: (name: string) => `Здравейте, ${name},`,
    cancelled: 'Следното събитие е отменено:',
    role: 'Бяхте записани за роля на това събитие. Вече не е нужно да я изпълнявате.',
    ticket_extended: 'Вашият билет е удължен със 7 дни, за да не загубите влизането.',
    ticket_contact: 'Билетът ви беше само за това събитие. Екипът ще се свърже с вас.',
    sorry: 'Извиняваме се за неудобството.',
  },
  en: {
    hi: (name: string) => `Hi ${name},`,
    cancelled: 'The following event has been cancelled:',
    role: 'You were booked for a role at this event. You no longer need to fill it.',
    ticket_extended: 'Your pass now runs 7 days longer, so you do not lose the entry.',
    ticket_contact: 'Your ticket was for this event only. The team will contact you.',
    sorry: 'We apologise for the inconvenience.',
  },
} as const

export const CANCEL_NOTICE_SUBJECT = (eventTitle: string) => `Отменено / Cancelled: ${eventTitle}`

export function EventCancelledNoticeEmail({ name, eventTitle, eventDateLabel, variant }: Props) {
  return (
    <EmailShell preview={CANCEL_NOTICE_SUBJECT(eventTitle)} title="Събитието е отменено / Event cancelled" lang="bg">
      <Section style={bodyPadding}>
        {(['bg', 'en'] as const).map((lang) => {
          const c = COPY[lang]
          return (
            <React.Fragment key={lang}>
              <Text style={{ fontSize: 15, color: '#111827', margin: '16px 0 8px' }}>{c.hi(name)}</Text>
              <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>{c.cancelled}</Text>
              <Text style={{ ...labelStyle, fontSize: 13, margin: '0 0 8px' }}>
                {eventTitle} · {eventDateLabel}
              </Text>
              <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>{c[variant]}</Text>
              <Text style={{ fontSize: 13, color: '#6b7280', margin: '0 0 16px' }}>{c.sorry}</Text>
            </React.Fragment>
          )
        })}
      </Section>
    </EmailShell>
  )
}
