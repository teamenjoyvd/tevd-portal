import { auth, currentUser } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { consumeCheckoutSlot } from '@/lib/rate-limit'
import { rememberEmailLanguage, siteLanguage } from '@/lib/server/email-language'
import { getStripe, isStripeConfigured } from '@/lib/server/stripe/client'
import { verifiedEmails } from '@/lib/server/tickets/passes'
import { getSale, isDoorOpen, placesLeft, singleModes } from '@/lib/server/tickets/sales'
import type { AttendMode } from '@/lib/server/tickets/flow'
import { resolveShareLink } from '@/lib/server/tickets/share'
import { getBaseUrl } from '@/lib/utils/base-url'
import { MAX_TICKET_QUANTITY } from '@/lib/events/ticket-quantity'

const person = { name: z.string().trim().min(2).max(200), email: z.email().max(320) }

/** Price, entries and currency are never read from the request. */
const bodySchema = z
  .object({
    event_id: z.uuid(),
    product_id: z.uuid(),
    ...person,
    door: z.boolean().default(false),
    // 2612-DEV-1078: a single ticket is for this evening, online or in the room; its place is held.
    mode: z.enum(['online', 'in_person']).nullish(),
    lang: z.enum(['en', 'bg']).default('bg'),
    quantity: z.number().int().min(1).max(MAX_TICKET_QUANTITY).default(1),
    // Tickets 2..quantity; ticket 1 is the buyer's. A null ticket is unnamed:
    // it goes to the buyer, who forwards it (2611-DEV-871).
    attendees: z.array(z.object(person).nullable()).max(MAX_TICKET_QUANTITY - 1).default([]),
    // ADR-022: the share link the buyer arrived through. A bad token credits nobody.
    share: z.string().max(200).nullish(),
  })
  .refine((b) => b.attendees.length === b.quantity - 1)
  // Online admission is one per email per event, so a repeated email would be a
  // ticket nobody can use. Unnamed tickets are not checked: whoever enters the
  // code joins under their own email.
  .refine((b) => {
    const emails = [b.email, ...b.attendees.flatMap((a) => (a === null ? [] : [a.email]))].map((e) => e.toLowerCase())
    return new Set(emails).size === emails.length
  })

const PRODUCT_NAMES = {
  single: { en: 'Event ticket', bg: 'Билет за събитие' },
  pack: { en: 'Ticket pack', bg: 'Пакет билети' },
} as const

const fail = (status: number, code: string) => Response.json({ error: 'Checkout unavailable', code }, { status })

/** Links the order to the caller only when the ticket is for their own verified email. */
async function buyerProfileId(supabase: ReturnType<typeof createServiceClient>, email: string): Promise<string | null> {
  const { userId } = await auth()
  if (!userId) return null
  const user = await currentUser()
  if (user === null || !verifiedEmails(user).includes(email.toLowerCase())) return null
  const { data, error } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
  if (error) throw error
  return data?.id ?? null
}

export async function POST(req: Request) {
  if (!isStripeConfigured()) return fail(503, 'not_configured')
  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return fail(400, 'invalid_input')
  const input = body.data

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
  if (!(await consumeCheckoutSlot(ip === '' ? 'unknown' : ip))) return fail(429, 'rate_limited')

  const supabase = createServiceClient()
  try {
    const sale = await getSale(supabase, input.event_id)
    if (sale === null) return fail(404, 'not_found')
    if (!sale.salesOpen) return fail(409, 'sales_closed')
    const product = sale.products.find((p) => p.id === input.product_id)
    if (product === undefined) return fail(404, 'not_found')
    // A pack is one person's entries; a door purchase admits the buyer tonight.
    if (input.quantity > 1 && (product.kind !== 'single' || input.door)) return fail(400, 'invalid_input')
    // 2612-DEV-1078: the place a purchase holds while paying. A door purchase
    // holds a room place; a single holds the place chosen; a pack holds none.
    let hold: AttendMode | null = null
    if (input.door) {
      if (!isDoorOpen(sale.event)) return fail(409, 'door_closed')
      hold = 'in_person'
    } else if (product.kind === 'single') {
      const { open, full } = singleModes(sale, await placesLeft(supabase, sale.event.id))
      if (input.mode == null) return fail(400, 'invalid_input')
      if (full.includes(input.mode)) return fail(409, 'full')
      if (!open.includes(input.mode)) return fail(400, 'invalid_input')
      hold = input.mode
    }

    await rememberEmailLanguage(supabase, input.email, await siteLanguage())
    const baseUrl = await getBaseUrl()
    // The place check and the hold happen together in the database (TK008 when full).
    const { data: orderId, error } = await supabase.rpc('create_ticket_order', {
      p_buyer_name: input.name,
      p_buyer_email: input.email,
      p_buyer_profile_id: await buyerProfileId(supabase, input.email),
      p_share_link_id: await resolveShareLink(supabase, sale.event.id, input.share),
      p_product_id: product.id,
      p_door_event_id: input.door ? sale.event.id : null,
      // No discount: the same price for every ticket.
      p_quantity: input.quantity,
      p_attendees: input.quantity > 1 ? input.attendees : null,
      p_total_cents: product.price_cents * input.quantity,
      p_hold_event_id: hold === null ? null : sale.event.id,
      p_hold_mode: hold,
    })
    if (error?.code === 'TK008') return fail(409, 'full')
    if (error) throw error
    const order = { id: orderId }

    const metadata = { order_id: order.id, event_id: sale.event.id }
    // 2612-DEV-1078: nobody can pay a session that was never made, so its place goes back.
    const release = async (err: unknown): Promise<never> => {
      const { error: releaseError } = await supabase.from('ticket_orders').update({ status: 'expired' }).eq('id', order.id).eq('status', 'pending')
      if (releaseError) console.error('[POST /api/tickets/checkout] release', releaseError.code)
      throw err
    }
    const session = await getStripe().checkout.sessions.create(
      {
        mode: 'payment',
        ui_mode: 'embedded_page',
        allowed_payment_method_types: ['card'],
        line_items: [
          {
            quantity: input.quantity,
            price_data: {
              currency: 'eur',
              unit_amount: product.price_cents,
              product_data: {
                name: `${PRODUCT_NAMES[product.kind === 'pack' ? 'pack' : 'single'][input.lang]} · ${sale.event.title}`,
              },
            },
          },
        ],
        client_reference_id: order.id,
        metadata,
        // Copied to the charge, which is how a refund or dispute finds its order.
        payment_intent_data: { metadata },
        customer_email: input.email,
        locale: input.lang,
        return_url: `${baseUrl}/events/${sale.event.id}/buy/return?session_id={CHECKOUT_SESSION_ID}`,
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      },
      { idempotencyKey: order.id },
    ).catch(release)

    // Until this is stored nobody can pay: the client secret has not left the server.
    const { error: storeError } = await supabase
      .from('ticket_orders')
      .update({ stripe_checkout_session_id: session.id })
      .eq('id', order.id)
    if (storeError) throw storeError
    return Response.json({ client_secret: session.client_secret })
  } catch (err) {
    console.error('[POST /api/tickets/checkout]', err instanceof Error ? err.name : 'error')
    return fail(500, 'failed')
  }
}
