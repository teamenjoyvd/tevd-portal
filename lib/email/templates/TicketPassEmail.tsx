import { Button, Img, Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding, labelStyle } from './_shell'

/** 2611-DEV-871: a ticket of a bulk order. `forward`: an unnamed one, held by the buyer to pass on. */
export type TicketPlace = { n: number; of: number; forward: boolean }
/** Where the code is entered, and the session it opens for. Never a Zoom link. */
export type TicketJoinPage = { url: string; when: string }
/** `paid`: only a ticket somebody bought is non-refundable; a free place or a code from the team is not (2612-DEV-1058). */
type Props = { name: string; code: string; paid: boolean; entries: number; expiresLabel: string; qrSrc: string; place?: TicketPlace | null; join?: TicketJoinPage | null }

// Both languages in one email: an order does not record the buyer's language.
const COPY = {
  bg: {
    hi: (name: string) => `Здравейте, ${name},`,
    entries: 'Брой влизания',
    expires: 'Валиден до (вкл.)',
    use: 'Покажете QR кода на входа или въведете кода на страницата на събитието, за да се присъедините онлайн.',
    useLink: (when: string) => `Покажете QR кода на входа или се включете онлайн: на ${when} отворете страницата за включване и въведете кода.`,
    button: 'Към страницата за включване',
    refund: 'Билетът не подлежи на възстановяване.',
    place: (n: number, of: number) => `Билет ${n} от ${of}.`,
    forward: 'Препратете този имейл на човека, който ще използва билета. Той въвежда кода и се включва със собственото си име.',
  },
  en: {
    hi: (name: string) => `Hi ${name},`,
    entries: 'Entries',
    expires: 'Valid through',
    use: 'Show the QR code at the door, or enter the code on the event page to join online.',
    useLink: (when: string) => `Show the QR code at the door, or join online: on ${when} open the join page and enter the code.`,
    button: 'Open the join page',
    refund: 'This ticket is non-refundable.',
    place: (n: number, of: number) => `Ticket ${n} of ${of}.`,
    forward: 'Forward this email to whoever uses this ticket. They enter the code and join under their own name.',
  },
} as const

export function TicketPassEmail({ name, code, paid, entries, expiresLabel, qrSrc, place = null, join = null }: Props) {
  return (
    <EmailShell preview="Вашият билет / Your ticket" title="Вашият билет / Your ticket" lang="bg">
      <Section style={bodyPadding}>
        <Text style={{ fontFamily: 'monospace', fontSize: 28, letterSpacing: 4, color: '#111827', margin: '0 0 12px' }}>
          {code}
        </Text>
        <Img src={qrSrc} alt="QR" width="240" height="240" />
        {(['bg', 'en'] as const).map((lang) => {
          const c = COPY[lang]
          return (
            <React.Fragment key={lang}>
              <Text style={{ fontSize: 15, color: '#111827', margin: '24px 0 8px' }}>{c.hi(name)}</Text>
              {place !== null && (
                <Text style={{ fontSize: 14, color: '#111827', margin: '0 0 8px', fontWeight: 600 }}>
                  {c.place(place.n, place.of)}{place.forward ? ` ${c.forward}` : ''}
                </Text>
              )}
              <Text style={{ fontSize: 14, color: '#374151', margin: '0 0 8px' }}>{join === null ? c.use : c.useLink(join.when)}</Text>
              {join !== null && (
                <Button href={join.url} style={{
                  backgroundColor: '#1a3c2e', color: '#ffffff', borderRadius: 8, padding: '12px 28px', margin: '0 0 12px',
                  fontSize: 15, fontWeight: 600, textDecoration: 'none', display: 'inline-block',
                }}>
                  {c.button}
                </Button>
              )}
              <Text style={{ ...labelStyle, margin: '0 0 4px' }}>
                {c.entries}: {entries} · {c.expires}: {expiresLabel}
              </Text>
              {paid && <Text style={{ fontSize: 13, color: '#374151', margin: '0' }}>{c.refund}</Text>}
            </React.Fragment>
          )
        })}
      </Section>
    </EmailShell>
  )
}
