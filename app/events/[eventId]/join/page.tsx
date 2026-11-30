import Link from 'next/link'
import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { sharedMeetingUrl } from '@/lib/server/meeting-url-visibility'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { TicketJoin } from './components/TicketJoin'
import { JoinActions } from './components/JoinActions'
import { CancelActions } from './components/CancelActions'
import { GuestJoinLink } from './components/GuestJoinLink'
import { ResendLinkForm } from '../components/ResendLinkForm'
import { t } from '@/lib/i18n'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'

type Props = {
  params:       Promise<{ eventId: string }>
  searchParams: Promise<{ token?: string; a?: string; share?: string }>
}

// -- Sub-components (module-scoped -- never defined inside render fn) ----------

function InvalidState({ eventId, reason, lang }: { eventId: string; reason: 'missing' | 'invalid' | 'expired' | 'revoked' | 'cancelled' | 'eventCancelled'; lang: 'en' | 'bg' }) {
  const message = reason === 'expired'
    ? t('event.join.linkExpired', lang)
    : reason === 'revoked'
    ? t('event.join.linkRevoked', lang)
    : reason === 'cancelled'
    ? t('event.join.linkCancelled', lang)
    : reason === 'eventCancelled'
    ? t('cal.eventCancelled', lang)
    : t('event.join.linkInvalid', lang)

  return (
    <>
      {/* Desktop */}
      <div
        className="hidden md:flex min-h-screen items-center justify-center px-6"
        style={{ backgroundColor: 'var(--bg-global)' }}
      >
        <div className="w-full max-w-sm text-center">
          <p className="text-xs font-bold tracking-widest uppercase mb-6" style={{ color: 'var(--status-alert-fg)' }}>
            {t('event.join.brandName', lang)}
          </p>
          <div
            className="rounded-2xl border px-8 py-10"
            style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
          >
            <p className="font-semibold text-base mb-2" style={{ color: 'var(--text-primary)' }}>{message}</p>
            <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
              {t('event.join.registerAgainDesc', lang)}
            </p>
            <Link
              href={`/events/${eventId}/register`}
              className="inline-block w-full rounded-xl py-3.5 text-sm font-semibold text-on-accent text-center hover:opacity-80 transition-opacity"
              style={{ backgroundColor: 'var(--brand-forest)' }}
            >
              {t('event.join.registerAgain', lang)}
            </Link>
            {reason === 'expired' && <ResendLinkForm eventId={eventId} />}
          </div>
        </div>
      </div>

      {/* Mobile */}
      <div
        className="md:hidden min-h-screen px-5 pt-12 pb-8"
        style={{ backgroundColor: 'var(--bg-global)' }}
      >
        <p className="text-xs font-bold tracking-widest uppercase mb-8" style={{ color: 'var(--status-alert-fg)' }}>
          {t('event.join.brandName', lang)}
        </p>
        <div
          className="rounded-2xl border px-5 py-8 text-center"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
        >
          <p className="font-semibold text-base mb-2" style={{ color: 'var(--text-primary)' }}>{message}</p>
          <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
            {t('event.join.registerAgainDesc', lang)}
          </p>
          <Link
            href={`/events/${eventId}/register`}
            className="block w-full rounded-xl py-3.5 text-sm font-semibold text-on-accent text-center active:opacity-70"
            style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}
          >
            {t('event.join.registerAgain', lang)}
          </Link>
          {reason === 'expired' && <ResendLinkForm eventId={eventId} />}
        </div>
      </div>
    </>
  )
}

// -- Page ----------------------------------------------------------------------

type JoinedEvent = {
  id:          string
  source:      string
  series_key:  string | null
  title:       string
  meeting_url: string | null
  start_time:  string
  end_time:    string
  cancelled_at: string | null
} | null

export default async function GuestJoinPage({ params, searchParams }: Props) {
  const { eventId } = await params
  const { token, a, share } = await searchParams

  const lang = await getLangFromCookies()

  const supabase = createServiceClient()

  const flow = await getTicketFlow(supabase, eventId)
  if (flow !== null) return <TicketJoin supabase={supabase} flow={flow} admissionId={a} lang={lang} share={share ?? null} />

  // Resolved by whichever branch below owns this request: the guest magic
  // link, or the token-free member URL.
  let registrantName: string
  let event: JoinedEvent

  // `?token=` is a supplied-but-empty token, not an absent one: it belongs in
  // the guest branch, where it resolves to InvalidState, never in the member
  // branch (2608-DEV-707 review).
  if (token !== undefined) {
    const { data: reg } = await supabase
      .from('guest_registrations')
      .select('id, name, event_id, expires_at, cancelled_at, calendar_events(id, source, series_key, title, meeting_url, start_time, end_time, cancelled_at)')
      .eq('token', token)
      .single()

    if (!reg)                                  return <InvalidState eventId={eventId} reason="invalid" lang={lang} />
    if (reg.event_id !== eventId)              return <InvalidState eventId={eventId} reason="invalid" lang={lang} />
    if (reg.cancelled_at !== null)             return <InvalidState eventId={eventId} reason="cancelled" lang={lang} />
    // expires_at is NULL for member registrations (2608-DEV-705), which never
    // expire. A member row cannot reach this branch anyway — `reg` is looked up
    // by `.eq('token', …)` and member rows have no token — but "no expiry" must
    // read as "not expired", never as "expired at epoch 0".
    if (reg.expires_at !== null && new Date(reg.expires_at) < new Date()) {
      return <InvalidState eventId={eventId} reason="expired" lang={lang} />
    }
    // 2611-DEV-825 (#821): no link and no attendance stamp for a cancelled event.
    if ((reg.calendar_events as unknown as JoinedEvent)?.cancelled_at) {
      return <InvalidState eventId={eventId} reason="eventCancelled" lang={lang} />
    }

    // Opening the magic link proves the email arrived, so the row is confirmed.
    // It is NOT attendance: mail scanners and link previews load this page too.
    // "Clicked join" is recorded by the Join button (recordJoinClick, ADR-022).
    // A failed write is logged and never fatal (2608-DEV-707 review).
    const { error: confirmError } = await supabase
      .from('guest_registrations')
      .update({ status: 'confirmed' })
      .eq('id', reg.id)
      .eq('status', 'pending')
    if (confirmError) console.error('Failed to confirm guest registration:', confirmError)

    registrantName = reg.name
    // Narrow joined relation -- PostgREST returns object for to-one FK
    event = reg.calendar_events as unknown as JoinedEvent
  } else {
    // -- Member path (2608-DEV-707) ------------------------------------------
    // The canonical, token-free attendance URL: same screen, same idempotent
    // stamp, same sharer notification as the guest magic link — the member
    // authenticates through Clerk instead of carrying a token. `/events/(.*)`
    // is in PUBLIC_ROUTE_PATTERNS, so clerkMiddleware runs without protecting:
    // `auth()` yields a null userId for an anonymous visitor, who falls through
    // to the same InvalidState the token-less URL always rendered.
    const { userId } = await auth()
    if (!userId) return <InvalidState eventId={eventId} reason="missing" lang={lang} />

    const { data: profile } = await supabase
      .from('profiles')
      .select('id')
      .eq('clerk_id', userId)
      .maybeSingle()

    if (!profile) return <InvalidState eventId={eventId} reason="missing" lang={lang} />

    const { data: reg } = await supabase
      .from('guest_registrations')
      .select('id, name, calendar_events(id, source, series_key, title, meeting_url, start_time, end_time, cancelled_at)')
      .eq('event_id', eventId)
      .eq('profile_id', profile.id)
      .is('cancelled_at', null)
      .maybeSingle()

    // No active member registration — indistinguishable, from here, from any
    // other token-less visit.
    if (!reg) return <InvalidState eventId={eventId} reason="missing" lang={lang} />
    if ((reg.calendar_events as unknown as JoinedEvent)?.cancelled_at) {
      return <InvalidState eventId={eventId} reason="eventCancelled" lang={lang} />
    }

    // No expiry check: member rows carry expires_at NULL by construction
    // (2608-DEV-705). Nothing is stamped on load; the Join button records the
    // click (recordJoinClick, ADR-022).

    registrantName = reg.name
    event = reg.calendar_events as unknown as JoinedEvent
  }

  const meetingUrl = event === null ? null : await sharedMeetingUrl(supabase, event)

  const actionProps = {
    eventId,
    eventTitle: event?.title      ?? '',
    meetingUrl,
    startTime:  event?.start_time  ?? '',
    endTime:    event?.end_time    ?? '',
  }

  return (
    <>
      {/* -- Desktop ----------------------------------------------------------- */}
      <div
        className="hidden md:flex min-h-screen items-center justify-center px-6"
        style={{ backgroundColor: 'var(--bg-global)' }}
      >
        <div className="w-full max-w-sm">
          <p className="text-xs font-bold tracking-widest uppercase mb-6 text-center" style={{ color: 'var(--status-alert-fg)' }}>
            {t('event.join.brandName', lang)}
          </p>
          <div
            className="rounded-2xl border px-8 py-10"
            style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
          >
            <p className="text-sm mb-1" style={{ color: 'var(--text-secondary)' }}>{t('event.join.youreJoining', lang)}</p>
            <h1 className="font-display text-xl font-semibold mb-6" style={{ color: 'var(--text-primary)' }}>
              {event?.title}
            </h1>
            <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
              {t('event.join.hiClick', lang).replace('{name}', registrantName)}
            </p>
            {meetingUrl ? (
              <GuestJoinLink
                eventId={eventId}
                token={token}
                href={meetingUrl}
                className="flex items-center justify-center w-full rounded-xl py-3.5 text-sm font-semibold text-on-accent hover:opacity-80 transition-opacity"
                style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}
              >
                {t('event.join.joinMeeting', lang)}
              </GuestJoinLink>
            ) : (
              <p className="text-sm text-center" style={{ color: 'var(--text-secondary)' }}>
                {t('event.join.noMeetingLink', lang)}
              </p>
            )}
            <JoinActions {...actionProps} />
            {/* Guest self-service cancel is token-driven. A member cancels from
                the calendar popup instead, so this is omitted on that branch. */}
            {token !== undefined && <CancelActions token={token} />}
          </div>
        </div>
      </div>

      {/* -- Mobile ------------------------------------------------------------ */}
      <div
        className="md:hidden min-h-screen px-5 pt-12 pb-8"
        style={{ backgroundColor: 'var(--bg-global)' }}
      >
        <p className="text-xs font-bold tracking-widest uppercase mb-8" style={{ color: 'var(--status-alert-fg)' }}>
          {t('event.join.brandName', lang)}
        </p>
        <div
          className="rounded-2xl border px-5 py-8"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
        >
          <p className="text-sm mb-1" style={{ color: 'var(--text-secondary)' }}>{t('event.join.youreJoining', lang)}</p>
          <h1 className="font-display text-xl font-semibold mb-5" style={{ color: 'var(--text-primary)' }}>
            {event?.title}
          </h1>
          <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>
            {t('event.join.hiTap', lang).replace('{name}', registrantName)}
          </p>
          {meetingUrl ? (
            <GuestJoinLink
              eventId={eventId}
              token={token}
              href={meetingUrl}
              className="flex items-center justify-center w-full rounded-xl py-3.5 text-sm font-semibold text-on-accent active:opacity-70"
              style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}
            >
              {t('event.join.joinMeeting', lang)}
            </GuestJoinLink>
          ) : (
            <p className="text-sm text-center" style={{ color: 'var(--text-secondary)' }}>
              {t('event.join.noMeetingLink', lang)}
            </p>
          )}
          <JoinActions {...actionProps} />
          {token !== undefined && <CancelActions token={token} />}
        </div>
      </div>
    </>
  )
}
