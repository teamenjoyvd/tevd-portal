'use client'

import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { switchMyMode } from '@/lib/actions/tickets'
import { t as translate, type TranslationKey } from '@/lib/i18n'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Message, errorText } from '../../components/TicketJoinCard'

type Props = { admissionId: string; eventId: string; to: 'online' | 'in_person'; lang: 'en' | 'bg'; disabled?: boolean }

const COPY = {
  in_person: { label: 'tickets.place.toInPerson', confirm: 'tickets.place.toInPersonConfirm' },
  online: { label: 'tickets.place.toOnline', confirm: 'tickets.place.toOnlineConfirm' },
} as const satisfies Record<Props['to'], { label: TranslationKey; confirm: TranslationKey }>

/**
 * 2612-DEV-958: move a place between online and in person, after a confirm.
 * Going in person leaves the online join page, so it lands on the page without
 * the place's link and says where the ticket went.
 */
export function SwitchModeButton({ admissionId, eventId, to, lang, disabled = false }: Props) {
  const t = (key: TranslationKey) => translate(key, lang)
  const router = useRouter()
  const copy = COPY[to]
  const run = useMutation({
    mutationFn: () => switchMyMode({ admissionId, to }),
    onSuccess: (r) => {
      if (!r.ok) return
      if (to === 'in_person') router.replace(`/events/${eventId}/join?switched=in_person`)
      else router.refresh()
    },
  })

  return (
    <div className="space-y-2">
      {run.isError && <Message alert text={errorText('failed', lang)} />}
      {run.data !== undefined && !run.data.ok && <Message alert text={errorText(run.data.code, lang)} />}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <button type="button" data-testid={`switch-to-${to}`} disabled={disabled || run.isPending}
            className="text-sm font-semibold underline disabled:opacity-40"
            style={{ color: 'var(--text-primary)', minHeight: 44 }}>
            {t(copy.label)}
          </button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(copy.label)}</AlertDialogTitle>
            <AlertDialogDescription>{t(copy.confirm)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('tickets.place.keep')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => run.mutate()}>{t('tickets.place.switchSubmit')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** A signed-in member's seat in the room, with the way to join online instead. */
export function InPersonPlace({ admissionId, eventId, name, lang, canSwitch }: {
  admissionId: string; eventId: string; name: string; lang: 'en' | 'bg'; canSwitch: boolean
}) {
  return (
    <section data-testid="in-person-place" className="space-y-2 rounded-container p-4"
      style={{ backgroundColor: 'var(--bg-card-raised)', border: '1px solid var(--border-default)' }}>
      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{translate('tickets.place.inPerson', lang)}</p>
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{name}</p>
      {canSwitch && <SwitchModeButton admissionId={admissionId} eventId={eventId} to="online" lang={lang} />}
    </section>
  )
}
