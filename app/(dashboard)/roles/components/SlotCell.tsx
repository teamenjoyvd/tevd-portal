'use client'

/**
 * [2611-DEV-875] One role cell of the /roles board. Every state is one line, so
 * a row never grows: who else asked, why a slot can't be requested, and the
 * withdraw / give-up actions open in a popover over the board instead.
 *
 * Click or tap opens the popover on every device (no hover): the same
 * behaviour for touch, mouse and keyboard.
 */
import { useState } from 'react'
import { Check, Clock, Plus, Users } from 'lucide-react'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { formatDayMonth } from '@/lib/format'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { SlotState } from '@/lib/roles/board'
import type { RoleRequester, RoleSlot, SlotLabel } from '@/lib/roles/types'
import type { TranslationKey } from '@/lib/i18n'

export const SLOT_LABEL_KEY: Record<SlotLabel, TranslationKey> = {
  HOST: 'event.roles.label.host',
  SPEAKER: 'event.roles.label.speaker',
  PRODUCTS: 'event.roles.label.products',
}

const PILL = 'relative inline-flex items-center gap-1 rounded-control px-2 text-xs font-semibold whitespace-nowrap min-h-9 md:min-h-[30px] md:gap-1.5 md:px-2.5'
// The open cell clips its children (overflow-hidden), so its buttons draw their focus ring inside.
const INSET_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]'
const CAPTION = 'text-[10px] font-semibold uppercase tracking-[0.08em]'
const ACTION = 'mt-1 w-full min-h-11 rounded-control border text-sm font-semibold transition-colors hover:bg-[var(--hover-surface)] md:min-h-9'

function Requesters({ title, list }: { title: string; list: RoleRequester[] }) {
  return (
    <>
      <span className={CAPTION} style={{ color: 'var(--text-secondary)' }}>{title}</span>
      <ul className="flex flex-col gap-1">
        {list.map((r) => (
          <li key={r.profileId} className="flex justify-between gap-3 text-[13px]">
            <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>{r.name}</span>
            <span className="flex-none tabular-nums" style={{ color: 'var(--text-secondary)' }}>{formatDayMonth(r.at)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function Card({ children, align }: { children: React.ReactNode; align: 'start' | 'center' | 'end' }) {
  return (
    <PopoverContent
      align={align}
      sideOffset={6}
      collisionPadding={12}
      className="z-50 flex w-[15rem] flex-col gap-1.5 p-3 text-left"
      style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)', borderRadius: 'var(--radius-container)' }}
    >
      {children}
    </PopoverContent>
  )
}

export function SlotCell({
  slot, state, started, align, busy, onRequest, onWithdraw,
}: {
  slot: RoleSlot
  state: SlotState
  /** The event has started: no "ask an admin", there is nothing left to change. */
  started: boolean
  align: 'start' | 'center' | 'end'
  busy: boolean
  onRequest: () => void
  onWithdraw: () => void
}) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const role = t(SLOT_LABEL_KEY[slot.label])
  const withRole = (key: TranslationKey) => t(key).replace('{{role}}', role)
  const n = slot.requests.length
  const count = (one: TranslationKey, other: TranslationKey) => t(n === 1 ? one : other).replace('{{n}}', String(n)).replace('{{role}}', role)
  const head = 'text-[13px] font-semibold'
  const sub = 'text-xs leading-snug'

  if (state.kind === 'filled') {
    return <span className="block min-w-0 truncate text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>{state.name}</span>
  }

  if (state.kind === 'open') {
    return (
      <div
        className="flex w-full min-h-11 overflow-hidden rounded-control border border-dashed md:min-h-[34px]"
        style={{ borderColor: 'var(--role-gap-line)', backgroundColor: 'var(--role-gap-bg)' }}
      >
        <button
          type="button"
          onClick={onRequest}
          disabled={busy}
          aria-label={withRole('event.roles.requestSlot')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1 px-1 text-xs font-semibold transition-colors hover:bg-[var(--hover-surface)] disabled:opacity-60 md:gap-1.5 ${INSET_RING}`}
          style={{ color: 'var(--text-primary)' }}
        >
          {/* At 390px a cell is ~104px: with a count beside it, the + would push "Request" out. */}
          <Plus aria-hidden className={`size-3.5 flex-none ${n > 0 ? 'hidden md:block' : ''}`} strokeWidth={2.6} />
          {t('event.roles.request')}
        </button>
        {n > 0 && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={count('event.roles.othersAsked.one', 'event.roles.othersAsked.other')}
                className={`flex w-[30px] flex-none items-center justify-center gap-0.5 border-l border-dashed text-xs font-semibold tabular-nums transition-colors hover:bg-[var(--hover-surface)] md:w-10 ${INSET_RING}`}
                style={{ borderColor: 'var(--role-gap-line)', color: 'var(--text-secondary)' }}
              >
                <Users aria-hidden className="hidden size-3 md:block" strokeWidth={2.4} />
                {n}
              </button>
            </PopoverTrigger>
            <Card align={align}>
              <Requesters title={count('event.roles.askedTitle.one', 'event.roles.askedTitle.other')} list={slot.requests} />
            </Card>
          </Popover>
        )}
      </div>
    )
  }

  if (state.kind === 'blocked') {
    const myRole = state.myLabel ? t(SLOT_LABEL_KEY[state.myLabel]) : ''
    const reason = t(`event.roles.reason.${state.reason}` as TranslationKey).replace('{{role}}', myRole)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${t('event.slot.open')}: ${reason}`}
            className="min-h-11 text-[13px] underline decoration-dotted underline-offset-4 md:min-h-[34px]"
            style={{ color: 'var(--text-secondary)', textDecorationColor: 'var(--text-secondary)' }}
          >
            {t('event.slot.open')}
          </button>
        </PopoverTrigger>
        <Card align={align}>
          <p className={sub} style={{ color: 'var(--text-primary)' }}>{reason}</p>
        </Card>
      </Popover>
    )
  }

  const lateText = (key: TranslationKey) => (
    <p className={sub} style={{ color: 'var(--text-secondary)' }}>{started ? t('event.roles.reason.started') : t(key)}</p>
  )

  if (state.kind === 'requested') {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={withRole('event.roles.pillRequested')}
            className={PILL}
            style={{ backgroundColor: 'var(--role-requested-bg)', color: 'var(--role-requested-fg)' }}
          >
            <Clock aria-hidden className="size-3 md:size-[13px]" strokeWidth={2.4} />
            {t('event.roles.requested')}
            {n > 0 && (
              <>
                <span className="hidden font-medium tabular-nums md:inline">{t('event.roles.plusOthers').replace('{{n}}', String(n))}</span>
                <span
                  className="absolute -top-[7px] -right-[7px] flex h-[18px] min-w-5 items-center justify-center rounded-control px-1 text-[10px] font-bold tabular-nums md:hidden"
                  style={{ backgroundColor: 'var(--text-primary)', color: 'var(--bg-global)' }}
                >
                  +{n}
                </span>
              </>
            )}
          </button>
        </PopoverTrigger>
        <Card align={align}>
          <span className={head} style={{ color: 'var(--text-primary)' }}>{withRole('event.roles.yourRequest')}</span>
          <span className={sub} style={{ color: 'var(--text-secondary)' }}>{t('event.roles.awaiting')}</span>
          {n > 0 && (
            <>
              <div className="my-1 h-px" style={{ backgroundColor: 'var(--border-default)' }} />
              <Requesters title={t('event.roles.alsoAsked')} list={slot.requests} />
            </>
          )}
          {state.canChange ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => { setOpen(false); onWithdraw() }}
              className={ACTION}
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('event.roles.withdraw')}
            </button>
          ) : lateText('event.roles.lateRequest')}
        </Card>
      </Popover>
    )
  }

  // mine
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={withRole('event.roles.pillMine')}
            className={PILL}
            style={{ backgroundColor: 'var(--role-mine-bg)', color: 'var(--role-mine-fg)' }}
          >
            <Check aria-hidden className="size-3 md:size-[13px]" strokeWidth={2.8} />
            {t('event.roles.you')}
          </button>
        </PopoverTrigger>
        <Card align={align}>
          <span className={head} style={{ color: 'var(--text-primary)' }}>{withRole('event.roles.youAre')}</span>
          <span className={sub} style={{ color: 'var(--text-secondary)' }}>{t('event.roles.approved')}</span>
          {state.canChange ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => { setOpen(false); setConfirming(true) }}
              className={ACTION}
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('event.roles.giveUp')}
            </button>
          ) : lateText('event.roles.lateChange')}
        </Card>
      </Popover>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{withRole('event.roles.giveUpTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('event.roles.giveUpBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('event.roles.keep')}</AlertDialogCancel>
            <AlertDialogAction onClick={onWithdraw}>{t('event.roles.giveUpConfirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
