import { Link, Section, Text } from '@react-email/components'
import * as React from 'react'
import { EmailShell, bodyPadding } from './_shell'

/** One thing that needs an admin, as the digest shows it (2612-DEV-960). */
export type DigestLine =
  | { kind: 'tracking_off'; url: string }
  | { kind: 'cancel_unfinished'; title: string; when: string; url: string }
  | { kind: 'event'; title: string; when: string; noEmail: number; zoomFailed: number; openRoles: number; url: string }
  | { kind: 'refunds'; count: number; url: string }
  | { kind: 'zoom'; count: number; url: string }

type Props = { name: string; lines: DigestLine[] }

const COPY = {
  bg: {
    hi: (name: string) => (name ? `Здравейте, ${name},` : 'Здравейте,'),
    intro: 'Това чака внимание в портала днес:',
    tracking_off: 'Проследяването на имейли не получава събития, затова „няма имейл“ не е надеждно.',
    cancel_unfinished: 'известията за отмяна не са завършени',
    noEmail: (n: number) => `${n} без получен имейл`,
    zoomFailed: (n: number) => `${n} без регистрация в Zoom`,
    openRoles: (n: number) => `${n} незаети роли`,
    refunds: (n: number) => `${n} платени билета за връщане в Stripe`,
    zoom: (n: number) => `${n} уебинара в Zoom чакат решение`,
    open: 'Отвори',
  },
  en: {
    hi: (name: string) => (name ? `Hi ${name},` : 'Hi,'),
    intro: 'This needs attention in the portal today:',
    tracking_off: 'Email tracking is not receiving events, so "no email" cannot be trusted.',
    cancel_unfinished: 'cancellation notices are not finished',
    noEmail: (n: number) => `${n} with no email received`,
    zoomFailed: (n: number) => `${n} not registered in Zoom`,
    openRoles: (n: number) => `${n} roles open`,
    refunds: (n: number) => `${n} paid tickets to refund in Stripe`,
    zoom: (n: number) => `${n} Zoom webinars need a decision`,
    open: 'Open',
  },
} as const

export const DIGEST_SUBJECT = (count: number) => `Внимание / Needs attention: ${count}`

type Copy = (typeof COPY)[keyof typeof COPY]

export function digestLineText(line: DigestLine, lang: 'en' | 'bg'): string {
  const c: Copy = COPY[lang]
  switch (line.kind) {
    case 'tracking_off': return c.tracking_off
    case 'cancel_unfinished': return `${line.title} · ${line.when}: ${c.cancel_unfinished}`
    case 'event': {
      const parts = [
        line.noEmail > 0 ? c.noEmail(line.noEmail) : null,
        line.zoomFailed > 0 ? c.zoomFailed(line.zoomFailed) : null,
        line.openRoles > 0 ? c.openRoles(line.openRoles) : null,
      ].filter((p) => p !== null)
      return `${line.title} · ${line.when}: ${parts.join(', ')}`
    }
    case 'refunds': return c.refunds(line.count)
    case 'zoom': return c.zoom(line.count)
  }
}

/** Both languages, Bulgarian first, like the other operational emails. */
export function AdminAttentionDigestEmail({ name, lines }: Props) {
  return (
    <EmailShell preview={DIGEST_SUBJECT(lines.length)} title="Внимание / Needs attention" lang="bg">
      <Section style={bodyPadding}>
        {(['bg', 'en'] as const).map((lang) => {
          const c = COPY[lang]
          return (
            <React.Fragment key={lang}>
              <Text style={{ fontSize: 15, color: '#111827', margin: '16px 0 8px' }}>{c.hi(name)}</Text>
              <Text style={{ fontSize: 15, color: '#374151', margin: '0 0 8px' }}>{c.intro}</Text>
              {lines.map((line, i) => (
                <Text key={i} style={{ fontSize: 14, color: '#374151', margin: '0 0 6px' }}>
                  • {digestLineText(line, lang)} — <Link href={line.url} style={{ color: '#bc4749' }}>{c.open}</Link>
                </Text>
              ))}
            </React.Fragment>
          )
        })}
      </Section>
    </EmailShell>
  )
}
