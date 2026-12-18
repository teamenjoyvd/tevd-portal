'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useRememberedGuest } from '../../components/useRememberedGuest'
import { KnownGuest, RememberBox } from '../../components/RememberedGuest'
import { useMutation } from '@tanstack/react-query'
import { loadStripe, type Stripe } from '@stripe/stripe-js'
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js'
import { ApiError } from '@/lib/api-error'
import { formatCurrency } from '@/lib/format'
import { t as translate, type TranslationKey } from '@/lib/i18n'
import { fetchJson } from '@/lib/utils/fetchJson'
import { MAX_TICKET_QUANTITY } from '@/lib/events/ticket-quantity'

type Product = { id: string; kind: 'single' | 'pack'; priceCents: number; entries: number; validityDays: number | null }
type Mode = 'online' | 'in_person'
type Props = {
  eventId: string
  door: boolean
  lang: 'en' | 'bg'
  onlineOver: boolean
  /** 2612-DEV-1078: what a single can be bought for (a place left), and what is full. */
  modes: Mode[]
  fullModes: Mode[]
  /** Places left per mode; null: no limit. */
  left: Record<Mode, number | null>
  products: Product[]
  initialName: string
  initialEmail: string
  publishableKey: string
  /** The `?share=` token the buyer arrived with; the server decides whether it credits anyone. */
  share: string | null
}

const ERROR_KEYS: Record<string, TranslationKey> = {
  sales_closed: 'tickets.buy.closed',
  door_closed: 'tickets.buy.doorClosed',
  full: 'tickets.buy.full',
  rate_limited: 'tickets.buy.rateLimited',
  invalid_input: 'tickets.buy.invalid',
}
const MODE_KEYS: Record<Mode, TranslationKey> = { online: 'tickets.buy.mode.online', in_person: 'tickets.buy.mode.inPerson' }
const FULL_KEYS: Record<Mode, TranslationKey> = { online: 'tickets.buy.onlineFull', in_person: 'tickets.buy.roomFull' }
const INPUT_CLASS = 'w-full border rounded-xl px-3 py-2.5 text-base sm:text-sm'
const INPUT_STYLE = { borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }

let stripePromise: Promise<Stripe | null> | null = null

export function BuyForm({ eventId, door, lang, onlineOver, modes, fullModes, left, products, initialName, initialEmail, publishableKey, share }: Props) {
  const t = (key: TranslationKey) => translate(key, lang)
  const router = useRouter()
  const [productId, setProductId] = useState(products[0].id)
  const [chosenMode, setMode] = useState<Mode | null>(null)
  const [name, setName] = useState(initialName)
  const [email, setEmail] = useState(initialEmail)
  // 2612-DEV-980: only for a guest; a signed-in member's form is filled from Clerk.
  const guest = useRememberedGuest(initialEmail === '')
  const who = guest.known ?? { name, email }
  const product = products.find((p) => p.id === productId) ?? products[0]
  // 2611-DEV-862: several singles in one order, one person each. Not for a pack
  // (one person's entries) or at the door (admits the buyer tonight).
  // 2611-DEV-871: a ticket left empty is unnamed: it goes to the buyer to forward.
  const bulk = product.kind === 'single' && !door
  // 2612-DEV-1078: a single is for this evening, online or in the room; its place is held.
  const mode = chosenMode !== null && modes.includes(chosenMode) ? chosenMode : modes[0]
  const maxCount = Math.max(1, Math.min(MAX_TICKET_QUANTITY, (bulk ? left[mode] : null) ?? MAX_TICKET_QUANTITY))
  const [quantity, setQuantity] = useState(1)
  const [attendees, setAttendees] = useState<{ name: string; email: string }[]>([])
  const count = bulk ? Math.min(quantity, maxCount) : 1
  const others = attendees.slice(0, count - 1)
  const named = (a: { name: string; email: string }) => a.name.trim() !== '' || a.email.trim() !== ''
  const emails = [email, ...others.filter(named).map((a) => a.email)].map((e) => e.trim().toLowerCase()).filter((e) => e !== '')
  const duplicate = new Set(emails).size !== emails.length

  const setCount = (n: number) => {
    const next = Math.min(maxCount, Math.max(1, n))
    setQuantity(next)
    setAttendees((list) => [...list, ...Array.from({ length: Math.max(0, next - 1 - list.length) }, () => ({ name: '', email: '' }))])
  }
  const setAttendee = (i: number, field: 'name' | 'email', value: string) =>
    setAttendees((list) => list.map((a, j) => (j === i ? { ...a, [field]: value } : a)))

  const checkout = useMutation({
    mutationFn: () => {
      guest.keep(who)
      stripePromise ??= loadStripe(publishableKey)
      return fetchJson<{ client_secret: string }>('/api/tickets/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: eventId, product_id: product.id, name: who.name, email: who.email, door, lang, quantity: count, share,
          mode: bulk ? mode : null,
          attendees: others.map((a) => (named(a) ? { name: a.name.trim(), email: a.email.trim() } : null)),
        }),
      })
    },
    // Someone else took the last places: show what is left now.
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'full') router.refresh()
    },
  })

  if (checkout.data && stripePromise) {
    return (
      <EmbeddedCheckoutProvider stripe={stripePromise} options={{ clientSecret: checkout.data.client_secret }}>
        <EmbeddedCheckout />
      </EmbeddedCheckoutProvider>
    )
  }

  const code = checkout.error instanceof ApiError ? checkout.error.code : undefined
  const errorKey: TranslationKey =
    code === 'full' && !door ? 'tickets.buy.justTaken' : (code !== undefined ? ERROR_KEYS[code] : undefined) ?? 'tickets.buy.error'
  const note = (text: string) => <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{text}</p>

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!checkout.isPending) checkout.mutate()
      }}
    >
      <fieldset className="space-y-2">
        <legend className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.choose')}</legend>
        {products.map((p) => (
          <label key={p.id} className="flex items-center gap-3 border rounded-xl px-3 py-3 text-sm cursor-pointer"
            style={{ borderColor: p.id === product.id ? 'var(--brand-crimson)' : 'var(--border-default)', color: 'var(--text-primary)' }}>
            <input type="radio" name="product" value={p.id} checked={p.id === product.id} onChange={() => setProductId(p.id)} />
            <span className="flex-1">
              {t(p.kind === 'pack' ? 'admin.tickets.kind.pack' : 'admin.tickets.kind.single')}
              {' · '}{t('admin.tickets.comp.entries')}: {p.entries}
            </span>
            <span className="font-semibold">{formatCurrency(p.priceCents / 100)}</span>
          </label>
        ))}
      </fieldset>
      {bulk && (
        <fieldset className="space-y-2" data-testid="buy-mode">
          <legend className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.how')}</legend>
          {modes.map((m) => (
            <label key={m} className="flex items-center gap-3 border rounded-xl px-3 py-3 text-sm cursor-pointer"
              style={{ borderColor: m === mode ? 'var(--brand-crimson)' : 'var(--border-default)', color: 'var(--text-primary)' }}>
              <input type="radio" name="mode" value={m} checked={m === mode} onChange={() => setMode(m)} />
              <span className="flex-1">{t(MODE_KEYS[m])}</span>
            </label>
          ))}
          {fullModes.map((m) => (
            <p key={m} className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t(FULL_KEYS[m])}</p>
          ))}
        </fieldset>
      )}
      {guest.known ? (
        <KnownGuest guest={guest.known} lang={lang} onForget={guest.forget} />
      ) : (
        <>
          <div>
            <label htmlFor="buy-name" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.name')}</label>
            <input id="buy-name" required minLength={2} maxLength={200} autoComplete="name" value={name}
              onChange={(e) => setName(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
          </div>
          <div>
            <label htmlFor="buy-email" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.email')}</label>
            <input id="buy-email" type="email" required maxLength={320} autoComplete="email" value={email}
              onChange={(e) => setEmail(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
          </div>
          {initialEmail === '' && <RememberBox checked={guest.remember} lang={lang} onChange={guest.setRemember} />}
        </>
      )}
      {bulk && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <span id="buy-quantity-label" className="text-sm" style={{ color: 'var(--text-primary)' }}>{t('tickets.buy.quantity')}</span>
            <div className="flex items-center gap-2" role="group" aria-labelledby="buy-quantity-label">
              <button type="button" onClick={() => setCount(count - 1)} disabled={count <= 1} aria-label={t('tickets.buy.fewer')}
                className="h-11 w-11 rounded-xl border text-lg disabled:opacity-40" style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}>−</button>
              <output aria-live="polite" className="w-8 text-center text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{count}</output>
              <button type="button" onClick={() => setCount(count + 1)} disabled={count >= maxCount} aria-label={t('tickets.buy.more')}
                className="h-11 w-11 rounded-xl border text-lg disabled:opacity-40" style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}>+</button>
            </div>
          </div>
          {count > 1 && (
            <>
              {note(t('tickets.buy.bulkNote'))}
              {others.map((a, i) => (
                <fieldset key={i} className="space-y-2 border rounded-xl p-3" style={{ borderColor: 'var(--border-default)' }}>
                  <legend className="text-xs px-1" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.ticketN').replace('{{n}}', String(i + 2))}</legend>
                  <input aria-label={`${t('tickets.buy.ticketN').replace('{{n}}', String(i + 2))}: ${t('tickets.buy.attendeeName')}`}
                    placeholder={`${t('tickets.buy.attendeeName')} (${t('tickets.buy.attendeeOptional').toLowerCase()})`}
                    required={named(a)} minLength={2} maxLength={200} value={a.name} onChange={(e) => setAttendee(i, 'name', e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
                  <input aria-label={`${t('tickets.buy.ticketN').replace('{{n}}', String(i + 2))}: ${t('tickets.buy.attendeeEmail')}`}
                    placeholder={`${t('tickets.buy.attendeeEmail')} (${t('tickets.buy.attendeeOptional').toLowerCase()})`}
                    type="email" required={named(a)} maxLength={320} value={a.email} onChange={(e) => setAttendee(i, 'email', e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
                </fieldset>
              ))}
              {duplicate && <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.buy.duplicateEmail')}</p>}
              <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('tickets.buy.total').replace('{{total}}', formatCurrency((product.priceCents * count) / 100))}
              </p>
            </>
          )}
        </div>
      )}
      {door && note(t('tickets.buy.doorNote'))}
      {bulk && note(t('tickets.buy.singleNote'))}
      {product.kind === 'pack' && !door && note(t('tickets.buy.packNote'))}
      {/* 2612-DEV-1078: a single is for this evening, so only a pack can still be used online later. */}
      {onlineOver && note(t(product.kind === 'pack' ? 'tickets.buy.onlineOverSeries' : 'tickets.buy.onlineOver'))}
      {product.validityDays !== null && note(t('tickets.buy.validity').replace('{{days}}', String(product.validityDays)))}
      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('tickets.buy.nonRefundable')}</p>
      {checkout.isError && <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }} role="alert">{t(errorKey)}</p>}
      <button type="submit" disabled={checkout.isPending || duplicate}
        className="w-full px-6 py-3 rounded-xl text-sm font-semibold text-on-accent disabled:opacity-40 hover:opacity-90 transition-opacity"
        style={{ backgroundColor: 'var(--brand-crimson)' }}>
        {checkout.isPending ? t('tickets.buy.loading') : t('tickets.buy.pay')}
      </button>
    </form>
  )
}
