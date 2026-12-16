import { Body, Button, Container, Head, Heading, Html, Img, Link, Preview, Section, Text } from '@react-email/components'
import * as React from 'react'
import { calDay, formatDayMonth, formatMonthShort, formatTime, formatWeekdayLong } from '@/lib/format'
import { sofiaDateKey } from '@/lib/calendar-dates'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import type { EmailMessage, EventCard, Lang } from './types'

// The look of every email (ADR-025). Email clients read no CSS variables, so
// these are the hexes of docs/design/DESIGN-SYSTEM.md. RED is for bad news only:
// a status, a fact or an item marked bad. Never a button, a link or a heading.
const FOREST = '#2d332a'
const PARCHMENT = '#faf8f3'
const OYSTER = '#f0ede6'
const INK = '#1a1f18'
const SOFT = '#5c5950'
const LINE = '#dcd7ca'
const TEAL = '#2c5964'
const RED = '#a93b3d'
const GREY = '#6a6559'

const FONT = "Montserrat, 'Helvetica Neue', Helvetica, Arial, sans-serif"
const MONO = 'Menlo, Consolas, monospace'

const line = (size: number, height: number, color = INK, top = 0): React.CSSProperties =>
  ({ margin: `${top}px 0 0`, fontSize: size, lineHeight: `${height}px`, color })

function EventBlock({ event, lang }: { event: EventCard; lang: Lang }) {
  const struck = event.off ? 'line-through' : undefined
  const day = event.today ? (lang === 'bg' ? 'Днес' : 'Today') : formatWeekdayLong(event.start, lang)
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ marginTop: 20, border: `1px solid ${LINE}`, borderRadius: 10, borderCollapse: 'separate' }}>
      <tbody>
        <tr>
          <td width={72} align="center" style={{ width: 72, backgroundColor: event.off ? GREY : FOREST, borderRadius: '9px 0 0 9px', padding: '12px 0' }}>
            <Text style={{ ...line(28, 30, PARCHMENT), fontWeight: 700 }}>{calDay(event.start)}</Text>
            <Text style={line(14, 18, PARCHMENT)}>{formatMonthShort(event.start, lang)}</Text>
          </td>
          <td style={{ padding: '12px 14px' }}>
            <Text style={{ ...line(16, 22), fontWeight: 700, textDecoration: struck }}>{event.title}</Text>
            <Text style={{ ...line(15, 21), textDecoration: struck }}>
              {`${day}, ${formatTime(event.start)}`}
              {event.wasStart !== undefined && <> <s style={{ color: SOFT }}>{sofiaDateKey(event.wasStart) === sofiaDateKey(event.start) ? formatTime(event.wasStart) : `${formatDayMonth(event.wasStart)}, ${formatTime(event.wasStart)}`}</s></>}
            </Text>
            {event.place !== undefined && <Text style={line(15, 21, SOFT)}>{event.place}</Text>}
            {event.wasPlace !== undefined && <Text style={line(15, 21, SOFT)}><s>{event.wasPlace}</s></Text>}
          </td>
        </tr>
      </tbody>
    </table>
  )
}

function Facts({ facts }: { facts: NonNullable<EmailMessage['facts']> }) {
  const cell: React.CSSProperties = { padding: '9px 0', borderBottom: `1px solid ${LINE}`, verticalAlign: 'top' }
  return (
    <table width="100%" cellPadding={0} cellSpacing={0} style={{ marginTop: 18, borderTop: `1px solid ${LINE}` }}>
      <tbody>
        {facts.map((f) => (
          <tr key={f.label}>
            <td width={104} style={{ ...cell, width: 104, fontSize: 15, lineHeight: '22px', color: SOFT }}>{f.label}</td>
            <td style={{ ...cell, fontSize: 16, lineHeight: '22px', fontWeight: 600, color: f.bad ? RED : INK }}>{f.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const linkStyle: React.CSSProperties = { color: TEAL, fontWeight: 600, textDecoration: 'underline' }

/** `baseUrl` serves the logo. */
export function EmailMessageView({ message: m, lang, baseUrl }: { message: EmailMessage; lang: Lang; baseUrl: string }) {
  const eventLine = m.event ? `${m.event.title}, ${calDay(m.event.start)} ${formatMonthShort(m.event.start, lang)}, ${formatTime(m.event.start)}` : null
  return (
    <Html lang={lang}>
      <Head>
        {/* Keeps mail apps from inverting the colours in dark mode. */}
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      {/* The grey line under the subject in an inbox. */}
      <Preview>{m.lead ?? m.text ?? eventLine ?? m.heading}</Preview>
      <Body style={{ margin: 0, padding: 0, backgroundColor: OYSTER, fontFamily: FONT }}>
        <Container style={{ maxWidth: 520, margin: '0 auto', padding: '18px 14px 24px' }}>
          <table role="presentation" cellPadding={0} cellSpacing={0} style={{ margin: '0 0 14px 4px' }}>
            <tbody>
              <tr>
                <td><Img src={`${baseUrl}/icons/icon-192.png`} alt="" width="26" height="26" style={{ borderRadius: 6 }} /></td>
                <td style={{ paddingLeft: 9, fontSize: 15, fontWeight: 600, color: FOREST }}>{'teamenjoyVD'}</td>
              </tr>
            </tbody>
          </table>

          <Section style={{ backgroundColor: '#ffffff', borderRadius: 12 }}>
            <div style={{ padding: '24px 20px' }}>
              {m.status && (
                <Text style={{ ...line(15, 20, m.status.tone === 'bad' ? RED : TEAL), margin: '0 0 8px', fontWeight: 700 }}>
                  {`${m.status.mark ?? (m.status.tone === 'bad' ? '✕' : '✓')}  ${m.status.text}`}
                </Text>
              )}
              <Heading as="h1" style={{ ...line(25, 31), fontWeight: 700 }}>{m.heading}</Heading>
              {m.lead && <Text style={line(16, 24, INK, 16)}>{m.lead}</Text>}
              {m.oneTimeCode && <Text style={{ ...line(38, 46, INK, 16), fontFamily: MONO, fontWeight: 700, letterSpacing: 5 }}>{m.oneTimeCode}</Text>}
              {m.event && <EventBlock event={m.event} lang={lang} />}
              {m.facts && m.facts.length > 0 && <Facts facts={m.facts} />}
              {m.items?.map((item, i) => (
                <div key={item.title} style={{ marginTop: 16, paddingBottom: 14, borderBottom: i < (m.items?.length ?? 0) - 1 ? `1px solid ${LINE}` : undefined }}>
                  <Text style={{ ...line(16, 22), fontWeight: 700 }}>{item.title}</Text>
                  <Text style={line(15, 22, item.bad ? RED : SOFT)}>{item.bad ? `✕  ${item.text}` : item.text}</Text>
                  <Text style={line(16, 26)}><Link href={item.action.url} style={linkStyle}>{item.action.label}</Link></Text>
                </div>
              ))}
              {m.text && <Text style={line(16, 24, INK, 16)}>{m.text}</Text>}
              {m.code && (
                <>
                  <Text style={line(15, 22, SOFT, 20)}>{m.code.label}</Text>
                  <Text style={{ ...line(25, 32, INK, 2), fontFamily: MONO, fontWeight: 700, letterSpacing: 2 }}>{m.code.value}</Text>
                </>
              )}
              {m.button && (
                <Button href={m.button.url} style={{ display: 'block', marginTop: 20, padding: '15px 18px', backgroundColor: FOREST, color: PARCHMENT, borderRadius: 8, fontSize: 17, lineHeight: '22px', fontWeight: 600, textAlign: 'center', textDecoration: 'none' }}>
                  {m.button.label}
                </Button>
              )}
              {m.note && <Text style={line(15, 23, SOFT, 14)}>{m.note}</Text>}
              {m.link && <Text style={line(16, 24, INK, 18)}><Link href={m.link.url} style={linkStyle}>{m.link.label}</Link></Text>}
              {m.qrSrc && <Img src={m.qrSrc} alt={lang === 'bg' ? 'QR код' : 'QR code'} width="184" height="184" style={{ margin: '20px auto 0' }} />}
              {m.smallPrint && <Text style={line(14, 22, SOFT, 14)}>{m.smallPrint}</Text>}
            </div>
          </Section>

          <Text style={{ ...line(13, 19, SOFT), margin: '16px 6px 0' }}>{m.footer}</Text>
        </Container>
      </Body>
    </Html>
  )
}

export function renderEmailMessage(message: EmailMessage, lang: Lang, baseUrl: string): Promise<string> {
  return renderEmailTemplate(React.createElement(EmailMessageView, { message, lang, baseUrl }))
}
