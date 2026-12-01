'use client'

/**
 * 2611-DEV-855 — the ticket line of the event popup, decided by the viewer's
 * own ticket state from /api/events/[id]. It only links to the pages that hand
 * out codes and join links; it never shows either.
 *
 * 2612-DEV-926: on a free event a signed-in member registers with one tap
 * (`onAttend`), which then opens the join page for an online place.
 */
import Link from 'next/link'
import AddToCalendarMenu from '@/components/AddToCalendarMenu'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { formatCurrency } from '@/lib/format'
import type { TranslationKey } from '@/lib/i18n'
import type { ViewerTicket } from '@/lib/server/tickets/viewer'

type Props = {
  eventId: string
  ticket: ViewerTicket
  t: (key: TranslationKey) => string
  /** A signed-in member on a free event: register in one tap. Absent for everyone else. */
  onAttend?: () => void
  onCancelAttend?: () => void
  attendPending?: boolean
  /** For Add to calendar once the viewer has a place; the entry carries the portal's join page. */
  calendar?: { title: string; startTime: string; endTime: string }
}

const PILL = 'inline-flex min-h-9 items-center rounded-full px-4 text-xs font-semibold transition-opacity hover:opacity-80 disabled:opacity-40'
const PILL_STYLE = { backgroundColor: 'var(--brand-forest)', color: 'var(--brand-parchment)' }

export function TicketBox({ eventId, ticket, t, onAttend, onCancelAttend, attendPending = false, calendar }: Props) {
  const base = `/events/${eventId}`
  let note: string | null = null
  let action: { href: string; label: string } | null = null
  let tap: { label: string } | null = null
  const member = onAttend !== undefined && ticket.kind === 'free'

  if (ticket.admitted && ticket.admitted_mode === 'in_person') {
    // In person has nothing to join; the door scans the emailed ticket.
    note = t(member ? 'tickets.popup.havePlace' : 'tickets.popup.haveTicket')
  } else if (ticket.admitted) {
    note = t(member ? 'tickets.popup.havePlace' : 'tickets.popup.haveTicket')
    action = { href: `${base}/join`, label: t('tickets.popup.join') }
  } else if (ticket.requested) {
    note = t('tickets.popup.requested')
  } else if (ticket.pass_entries_left > 0) {
    note = t('tickets.popup.passLeft').replace('{{n}}', String(ticket.pass_entries_left))
    action = { href: `${base}/register`, label: t('tickets.popup.usePass') }
  } else if (member) {
    note = t('tickets.popup.free')
    tap = { label: t('tickets.popup.join') }
  } else if (ticket.kind === 'free') {
    note = t('tickets.popup.free')
    action = { href: `${base}/register`, label: t('tickets.popup.register') }
  } else if (ticket.selling && ticket.price_cents !== null) {
    note = formatCurrency(ticket.price_cents / 100)
    action = { href: `${base}/buy`, label: t('tickets.popup.buy') }
  } else {
    note = t('tickets.popup.soon')
  }

  const canCancel = member && onCancelAttend !== undefined && (ticket.admitted || ticket.requested)

  return (
    <div className="space-y-2" data-testid="ticket-box">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{note}</span>
        {action && <Link href={action.href} className={PILL} style={PILL_STYLE}>{action.label}</Link>}
        {tap && (
          <button type="button" onClick={onAttend} disabled={attendPending} className={PILL} style={PILL_STYLE} data-testid="ticket-attend">
            {attendPending ? '…' : tap.label}
          </button>
        )}
      </div>
      {ticket.admitted && ticket.admitted_mode === 'in_person' && (
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('tickets.popup.inPerson')}</p>
      )}
      {ticket.admitted && calendar !== undefined && calendar.startTime !== '' && calendar.endTime !== '' && (
        <AddToCalendarMenu
          title={calendar.title}
          startTime={calendar.startTime}
          endTime={calendar.endTime}
          // Never the meeting itself: the portal page, where Join is a press (ADR-022).
          meetingUrl={ticket.admitted_mode === 'online' && typeof window !== 'undefined' ? `${window.location.origin}${base}/join` : null}
        />
      )}
      {canCancel && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <button type="button" disabled={attendPending}
              className="text-xs font-medium hover:opacity-70 transition-opacity disabled:opacity-40"
              style={{ color: 'var(--status-alert-fg)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
              {t('cal.cantAttend')}
            </button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('cal.cancelAttendTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('cal.cancelAttendDesc')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('event.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={onCancelAttend}>{t('cal.cantAttend')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}
