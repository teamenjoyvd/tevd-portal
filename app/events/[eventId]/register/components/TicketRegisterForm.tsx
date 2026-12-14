'use client'

import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { registerBp, registerFree, requestPlace } from '@/lib/actions/tickets'
import type { AttendMode } from '@/lib/server/tickets/flow'
import { t as translate, type TranslationKey } from '@/lib/i18n'
import {
  BUTTON_CLASS, BUTTON_STYLE, INPUT_CLASS, INPUT_STYLE, Message, PersonalJoinLink, TicketJoinCard, errorText,
} from '../../components/TicketJoinCard'
import { useRememberedGuest } from '../../components/useRememberedGuest'
import { KnownGuest, RememberBox } from '../../components/RememberedGuest'

type Props = {
  eventId: string
  lang: 'en' | 'bg'
  member: { name: string; email: string } | null
  heldIds: string[]
  share: string | null
  /** How this event can be attended, preferred first; never empty. */
  modes: AttendMode[]
  /** 2612-DEV-1026: on /bp, register for whatever session it opens; full is full. 1027: code is ?s=. */
  bp?: { series: string | null; code: string | null }
}

const MODE_KEY: Record<AttendMode, TranslationKey> = {
  online: 'tickets.register.modeOnline',
  in_person: 'tickets.register.modeInPerson',
}

export function TicketRegisterForm({ eventId, lang, member, heldIds, share, modes, bp }: Props) {
  const t = (key: TranslationKey) => translate(key, lang)
  const [name, setName] = useState(member?.name ?? '')
  const [email, setEmail] = useState(member?.email ?? '')
  const [mode, setMode] = useState<AttendMode>(modes[0])
  // 2612-DEV-980: a guest who asked to be remembered registers in one tap.
  const guest = useRememberedGuest(member === null)
  const who = guest.known ?? { name, email }
  const input = () => ({ eventId, name: who.name, email: who.email, shareToken: share, mode })
  const register = useMutation({
    mutationFn: async () => {
      const result = bp ? await registerBp({ name: who.name, email: who.email, series: bp.series, code: bp.code }) : await registerFree(input())
      if (result.ok) guest.keep(who)
      return result
    },
  })
  const request = useMutation({
    mutationFn: async () => {
      const result = await requestPlace(input())
      if (result.ok) guest.keep(who)
      return result
    },
  })

  if (request.data?.ok) {
    return <Message text={t(request.data.created ? 'tickets.register.requested' : 'tickets.register.requestKnown')} />
  }

  if (register.data?.ok) {
    const { admissionId, ready } = register.data
    if (admissionId === null) return <Message text={t('tickets.register.check')} />
    if (register.data.mode === 'in_person') {
      return (
        <div className="space-y-4">
          <Message text={t('tickets.register.done')} />
          <Message text={t('tickets.register.inPersonDone')} />
        </div>
      )
    }
    return (
      <div className="space-y-4">
        <Message text={t('tickets.register.done')} />
        {/* data-bp-join: /bp logs Join pressed (2612-DEV-1028). */}
        {!heldIds.includes(admissionId) && <div data-bp-join><TicketJoinCard admissionId={admissionId} lang={lang} held /></div>}
        {/* 2612-DEV-1042: the link itself, as well as by email; /bp sends back the session it registered. */}
        <PersonalJoinLink eventId={register.data.eventId ?? eventId} admissionId={admissionId} lang={lang} />
        <Message text={t(ready ? 'tickets.register.sentTo' : 'tickets.join.notReady')} />
      </div>
    )
  }

  const full = register.data !== undefined && !register.data.ok && register.data.code === 'full'
  if (full && bp) return <Message alert text={t('tickets.bp.fullText')} />
  const failure =
    request.isError ? 'failed'
    : request.data !== undefined && !request.data.ok ? request.data.code
    : register.isError ? 'failed'
    : register.data !== undefined && !register.data.ok && !full ? register.data.code
    : null
  const busy = register.isPending || request.isPending

  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault()
      if (busy) return
      if (full) request.mutate()
      else register.mutate()
    }}>
      {/* 2612-DEV-1029: on /bp a remembered guest is greeted and registers in one tap. */}
      {bp && guest.known ? (
        <p data-testid="bp-welcome" className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('tickets.bp.welcomeBack').replace('{{name}}', guest.known.name.split(/\s+/)[0])}
        </p>
      ) : (
        <Message text={t(modes.includes('online') ? 'tickets.register.intro' : 'tickets.register.introInPerson')} />
      )}
      {guest.known ? (
        <KnownGuest guest={guest.known} lang={lang} onForget={guest.forget} />
      ) : (
        <>
          <div>
            <label htmlFor="ticket-name" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.name')}</label>
            <input id="ticket-name" required minLength={2} maxLength={200} autoComplete="name" value={name}
              readOnly={member !== null && member.name !== ''} onChange={(e) => setName(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
          </div>
          <div>
            <label htmlFor="ticket-email" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t('tickets.buy.email')}</label>
            <input id="ticket-email" type="email" required maxLength={320} autoComplete="email" value={email}
              readOnly={member !== null} onChange={(e) => setEmail(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
          </div>
          {member === null && <RememberBox checked={guest.remember} lang={lang} onChange={guest.setRemember} />}
        </>
      )}
      {modes.length > 1 && (
        <fieldset>
          <legend className="text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>{t('tickets.register.modeLabel')}</legend>
          <div className="grid grid-cols-2 gap-2">
            {modes.map((m) => (
              <label key={m} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm cursor-pointer min-h-11"
                style={{ border: `1px solid ${mode === m ? 'var(--brand-crimson)' : 'var(--border-default)'}`, color: 'var(--text-primary)' }}>
                <input type="radio" name="ticket-mode" value={m} checked={mode === m} disabled={full}
                  onChange={() => setMode(m)} />
                {t(MODE_KEY[m])}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {full && <Message alert text={t('tickets.register.full')} />}
      {failure !== null && <Message alert text={errorText(failure, lang)} />}
      <button type="submit" disabled={busy} className={BUTTON_CLASS} style={BUTTON_STYLE}>
        {busy ? t('tickets.join.working') : t(full ? 'tickets.register.request' : 'tickets.register.submit')}
      </button>
    </form>
  )
}
