'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { cancelMyPlace, fixMyEmail, resendMyLink, type TicketError } from '@/lib/actions/tickets'
import { t as translate, type TranslationKey } from '@/lib/i18n'
import type { Exit, Stage } from '@/lib/journey'
import { JOURNEY_STYLES, journeyLabelKey } from '@/components/journey/StagePill'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { SwitchModeButton } from './SwitchMode'
import { BUTTON_CLASS, BUTTON_STYLE, INPUT_CLASS, INPUT_STYLE, Message, errorText } from '../../components/TicketJoinCard'

type Props = {
  admissionId: string
  eventId: string
  lang: 'en' | 'bg'
  stage: Stage
  exit: Exit | null
  /** Already masked on the server. */
  email: string | null
  /** 2612-DEV-1055: a link was emailed. Someone who joined with their ticket's code on this device got none. */
  emailed: boolean
  /** Correcting the address is only offered before the event starts. */
  canFixEmail: boolean
  /** 2612-DEV-958: the event also has a room, and it has not started. */
  canSwitch: boolean
}

type Result = { ok: true; emailed?: boolean } | { ok: false; code: TicketError }

const linkButton = 'text-sm font-semibold underline disabled:opacity-40'
const text = { color: 'var(--text-primary)', minHeight: 44 }

/**
 * The attendee's own place (2611-DEV-903): where they are in the journey and
 * the three things they can do about it without asking an organiser.
 * Shown only to the device that holds the place.
 */
export function MyPlace({ admissionId, eventId, lang, stage, exit, email, emailed, canFixEmail, canSwitch }: Props) {
  const t = (key: TranslationKey) => translate(key, lang)
  const router = useRouter()
  const [fixing, setFixing] = useState(false)
  const [address, setAddress] = useState('')
  const done = (r: Result) => { if (r.ok) router.refresh() }

  const resend = useMutation({ mutationFn: () => resendMyLink({ admissionId }) })
  const fix = useMutation({
    mutationFn: () => fixMyEmail({ admissionId, email: address }),
    onSuccess: (r) => { if (r.ok) { setFixing(false); setAddress('') } done(r) },
  })
  const cancel = useMutation({ mutationFn: () => cancelMyPlace({ admissionId }), onSuccess: done })

  const style = JOURNEY_STYLES[exit ?? stage]
  const last = cancel.data ?? fix.data ?? resend.data
  const failed = cancel.isError || fix.isError || resend.isError
  const busy = resend.isPending || fix.isPending || cancel.isPending

  return (
    <section data-testid="my-place" className="space-y-3 rounded-container p-4"
      style={{ backgroundColor: 'var(--bg-card-raised)', border: '1px solid var(--border-default)' }}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('tickets.place.title')}</p>
        <span data-testid="my-place-stage" data-stage={stage} data-exit={exit ?? ''}
          className="text-xs font-semibold px-2 py-0.5 rounded-control whitespace-nowrap"
          style={{ backgroundColor: style.bg, color: style.color }}>
          {t(journeyLabelKey(stage, exit))}
        </span>
      </div>

      {email !== null && (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t(emailed ? 'tickets.place.sentTo' : 'tickets.place.address').replace('{{email}}', email)}
        </p>
      )}

      {failed && <Message alert text={errorText('failed', lang)} />}
      {last !== undefined && !last.ok && <Message alert text={errorText(last.code, lang)} />}
      {resend.data?.ok === true && <Message text={t(resend.data.emailed === false ? 'tickets.err.failed' : 'tickets.place.resent')} />}
      {fix.data?.ok === true && <Message text={t('tickets.place.fixed')} />}

      <div className="flex flex-wrap gap-x-4">
        <button type="button" disabled={busy} onClick={() => resend.mutate()} className={linkButton} style={text}>
          {t(emailed ? 'tickets.place.resend' : 'tickets.place.sendLink')}
        </button>
        {canFixEmail && !fixing && (
          <button type="button" disabled={busy} onClick={() => setFixing(true)} className={linkButton} style={text}>
            {t('tickets.place.fix')}
          </button>
        )}
      </div>

      {canSwitch && <SwitchModeButton admissionId={admissionId} eventId={eventId} to="in_person" lang={lang} disabled={busy} />}

      {fixing && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!fix.isPending) fix.mutate() }}>
          <input type="email" required autoComplete="email" aria-label={t('tickets.place.newEmail')}
            placeholder={t('tickets.place.newEmail')} value={address} onChange={(e) => setAddress(e.target.value)}
            className={INPUT_CLASS} style={INPUT_STYLE} />
          <button type="submit" disabled={busy} className={BUTTON_CLASS} style={BUTTON_STYLE}>{t('tickets.place.fixSubmit')}</button>
        </form>
      )}

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <button type="button" disabled={busy} className={linkButton} style={{ ...text, color: 'var(--status-alert-fg)' }}>
            {t('tickets.place.cancel')}
          </button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('tickets.place.cancel')}</AlertDialogTitle>
            <AlertDialogDescription>{t('tickets.place.cancelConfirm')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('tickets.place.keep')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => cancel.mutate()}>{t('tickets.place.cancelSubmit')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
