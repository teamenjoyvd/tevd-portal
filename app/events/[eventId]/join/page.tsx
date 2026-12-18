import Link from 'next/link'
import { createServiceClient } from '@/lib/supabase/service'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { TicketJoin } from './components/TicketJoin'
import { t } from '@/lib/i18n'
import { BackToSite, BrandLink } from '@/components/layout/BrandLink'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'

type Props = {
  params:       Promise<{ eventId: string }>
  searchParams: Promise<{ token?: string; a?: string; share?: string; switched?: string }>  // token: old magic links, ignored
}

// -- Sub-components (module-scoped -- never defined inside render fn) ----------

function InvalidState({ eventId, lang }: { eventId: string; lang: 'en' | 'bg' }) {
  const message = t('event.join.linkInvalid', lang)

  // One responsive tree (2611-DEV-892), not a desktop and a mobile copy.
  return (
    <div
      className="min-h-screen px-5 pt-12 pb-8 md:flex md:items-center md:justify-center md:px-6 md:py-0"
      style={{ backgroundColor: 'var(--bg-global)' }}
    >
      <div className="w-full md:max-w-sm md:text-center">
        <div className="mb-8 md:mb-6">
          <BrandLink label={t('nav.backToSite', lang)} />
        </div>
        <div
          className="rounded-2xl border px-5 py-8 md:px-8 md:py-10 text-center"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}
        >
          <p className="font-semibold text-base mb-2" style={{ color: 'var(--text-primary)' }}>{message}</p>
          <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
            {t('event.join.registerAgainDesc', lang)}
          </p>
          <Link
            href={`/events/${eventId}/register`}
            className="block w-full rounded-xl py-3.5 text-sm font-semibold text-on-accent text-center hover:opacity-80 active:opacity-70 transition-opacity"
            style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}
          >
            {t('event.join.registerAgain', lang)}
          </Link>
        </div>
        <div className="mt-6 text-center">
          <BackToSite label={t('nav.backToSite', lang)} />
        </div>
      </div>
    </div>
  )
}

// -- Page ----------------------------------------------------------------------

export default async function GuestJoinPage({ params, searchParams }: Props) {
  const { eventId } = await params
  const { a, share, switched } = await searchParams

  const lang = await getLangFromCookies()
  const supabase = createServiceClient()

  const flow = await getTicketFlow(supabase, eventId)
  if (flow !== null) return <TicketJoin supabase={supabase} flow={flow} admissionId={a} lang={lang} share={share ?? null} switched={switched === 'in_person'} />

  // 2612-DEV-934: every registration is a ticket admission, and every event
  // open for registration takes the ticket flow. What reaches here is an old
  // magic link (?token=, guest_registrations, now frozen) or an event nobody
  // can register for: the link no longer works, and Register says what can.
  return <InvalidState eventId={eventId} lang={lang} />
}
