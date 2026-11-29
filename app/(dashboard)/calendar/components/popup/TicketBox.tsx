'use client'

/**
 * 2611-DEV-855 — the ticket line of the event popup, decided by the viewer's
 * own ticket state from /api/events/[id]. It only links to the pages that hand
 * out codes and join links; it never shows either.
 */
import Link from 'next/link'
import { formatCurrency } from '@/lib/format'
import type { TranslationKey } from '@/lib/i18n'
import type { ViewerTicket } from '@/lib/server/tickets/viewer'

export function TicketBox({ eventId, ticket, t }: { eventId: string; ticket: ViewerTicket; t: (key: TranslationKey) => string }) {
  const base = `/events/${eventId}`
  let note: string | null = null
  let action: { href: string; label: string } | null = null

  if (ticket.admitted) {
    note = t('tickets.popup.haveTicket')
    action = { href: `${base}/join`, label: t('tickets.popup.join') }
  } else if (ticket.pass_entries_left > 0) {
    note = t('tickets.popup.passLeft').replace('{{n}}', String(ticket.pass_entries_left))
    action = { href: `${base}/register`, label: t('tickets.popup.usePass') }
  } else if (ticket.kind === 'free') {
    note = t('tickets.popup.free')
    action = { href: `${base}/register`, label: t('tickets.popup.register') }
  } else if (ticket.selling && ticket.price_cents !== null) {
    note = formatCurrency(ticket.price_cents / 100)
    action = { href: `${base}/buy`, label: t('tickets.popup.buy') }
  } else {
    note = t('tickets.popup.soon')
  }

  return (
    <div className="flex items-center justify-between gap-3" data-testid="ticket-box">
      <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{note}</span>
      {action && (
        <Link
          href={action.href}
          className="inline-flex min-h-9 items-center rounded-full px-4 text-xs font-semibold transition-opacity hover:opacity-80"
          style={{ backgroundColor: 'var(--brand-forest)', color: 'var(--brand-parchment)' }}
        >
          {action.label}
        </Link>
      )}
    </div>
  )
}
