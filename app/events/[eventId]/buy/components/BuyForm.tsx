'use client'

import { useState } from 'react'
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
type Props = {
  eventId: string
  door: boolean
  lang: 'en' | 'bg'
  onlineOver: boolean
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
const INPUT_CLASS = 'w-full border rounded-xl px-3 py-2.5 text-base sm:text-sm'
const INPUT_STYLE = { borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }

let stripePromise: Promise<Stripe | null> | null = null

export function BuyForm({ eventId, door, lang, onlineOver, products, initialName, initialEmail, publishableKey, share }: Props) {
  const t = (key: TranslationKey) => translate(key, lang)
  const [productId, setProductId] = useState(products[0].id)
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
  const [quantity, setQuantity] = useState(1)
  const [attendees, setAttendees] = useState<{ name: string; email: string }[]>([])
  const count = bulk ? quantity : 1
  const others = attendees.slice(0, count - 1)
  const named = (a: { name: string; email: string }) => a.name.trim() !== '' || a.email.trim() !== ''
  const emails = [email, ...others.filter(named).map((a) => a.email)].map((e) => e.trim().toLowerCase()).filter((e) => e !== '')
  const duplicate = new Set(emails).size !== emails.length

  const setCount = (n: number) => {
    const next = Math.min(MAX_TICKET_QUANTITY, Math.max(1, n))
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
          attendees: others.map((a) => (named(a) ? { name: a.name.trim(), email: a.email.trim() } : null)),
        }),
      })
    },
  })

  if (checkout.data && stripePromise) {
    return (
      <EmbeddedCheckoutProvider stripe={stripePromise} options={{ clientSecret: checkout.data.client_secret }}>
        <EmbeddedCheckout />
      </EmbeddedCheckoutProvider>
    )
  }

  const errorKey: TranslationKey =
    (checkout.error instanceof ApiError && checkout.error.code !== undefined ? ERROR_KEYS[checkout.error.code] : undefined) ??
    'tickets.buy.error'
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
              <button type="button" onClick={() => setCount(quantity - 1)} disabled={quantity <= 1} aria-label={t('tickets.buy.fewer')}
                className="h-11 w-11 rounded-xl border text-lg disabled:opacity-40" style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}>−</button>
              <output aria-live="polite" className="w-8 text-center text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{quantity}</output>
              <button type="button" onClick={() => setCount(quantity + 1)} disabled={quantity >= MAX_TICKET_QUANTITY} aria-label={t('tickets.buy.more')}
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
      {onlineOver && note(t(product.validityDays === null ? 'tickets.buy.onlineOver' : 'tickets.buy.onlineOverSeries'))}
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
