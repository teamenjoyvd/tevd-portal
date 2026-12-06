'use client'

import { useMutation } from '@tanstack/react-query'
import { expressJoinInterest } from '@/lib/actions/tickets'
import { t as translate, type TranslationKey } from '@/lib/i18n'
import { BUTTON_CLASS, BUTTON_STYLE, Message, errorText } from '../../components/TicketJoinCard'

/**
 * 2607-DEV-593: a guest who came through a share link tells the member who
 * invited them they would like to hear about joining. Pressing it emails the
 * sharer once; the server checks the device, the share link and the window.
 */
export function JoinInterest({ admissionId, sharerName, alreadySent, lang }: {
  admissionId: string
  sharerName: string | null
  alreadySent: boolean
  lang: 'en' | 'bg'
}) {
  const t = (key: TranslationKey) => translate(key, lang)
  const send = useMutation({ mutationFn: () => expressJoinInterest({ admissionId }) })
  const sent = alreadySent || send.data?.ok === true
  const failure = send.isError ? 'failed' : send.data !== undefined && !send.data.ok ? send.data.code : null

  return (
    <section className="rounded-container border p-4 space-y-3" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}>
      <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('tickets.interest.title')}</h2>
      {sent ? (
        <Message text={t('tickets.interest.sent')} />
      ) : (
        <>
          <p className="text-sm break-words" style={{ color: 'var(--text-secondary)' }}>
            {sharerName !== null ? t('tickets.interest.body').replace('{{name}}', sharerName) : t('tickets.interest.bodyNoName')}
          </p>
          <button type="button" disabled={send.isPending} onClick={() => send.mutate()} className={BUTTON_CLASS} style={BUTTON_STYLE}>
            {t('tickets.interest.button')}
          </button>
        </>
      )}
      {failure !== null && <Message alert text={errorText(failure, lang)} />}
    </section>
  )
}
