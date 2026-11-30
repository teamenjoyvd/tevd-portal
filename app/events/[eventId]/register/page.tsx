import { notFound } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { TicketRegister } from './components/TicketRegister'
import { ShareVisitBeacon } from './components/ShareVisitBeacon'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'

type Props = {
  params:       Promise<{ eventId: string }>
  searchParams: Promise<{ share?: string }>
}

/**
 * The register page of any event open for registration. 2612-DEV-926: every
 * registration is a ticket admission, free or paid, guest or member, so this
 * is the ticket flow; an event with none is not found.
 */
export default async function GuestRegisterPage({ params, searchParams }: Props) {
  const { eventId } = await params
  const { share } = await searchParams
  return (
    <>
      {share !== undefined && share !== '' && <ShareVisitBeacon token={share} />}
      <RegisterContent eventId={eventId} share={share} />
    </>
  )
}

async function RegisterContent({ eventId, share }: { eventId: string; share: string | undefined }) {
  const supabase = createServiceClient()
  const lang = await getLangFromCookies()
  const flow = await getTicketFlow(supabase, eventId)
  if (flow === null) notFound()
  return <TicketRegister supabase={supabase} flow={flow} lang={lang} share={share ?? null} />
}
