'use client'

/**
 * [2611-DEV-843, 2611-DEV-875] The schedule view of /roles: which events still
 * need a host, speaker or products person, who holds the rest, and the
 * viewer's own requests and roles. Rules live in lib/roles/board.ts; one cell
 * is SlotCell.
 *
 * One responsive layout: each event is a card under md and a grid row from md
 * up, from the same markup, so the two can never drift apart. Events are
 * grouped by ISO week, each week under a band with its open-slot count.
 */
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient, ApiError } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { formatDate, formatDayMonth, formatTime, formatWeekdayShort } from '@/lib/format'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  filterCounts, matchesFilter, slotState, splitBoard, weekGroups,
  type BoardFilter, type WeekGroup,
} from '@/lib/roles/board'
import { SLOT_LABELS, type RoleEvent, type SlotLabel } from '@/lib/roles/types'
import type { TranslationKey } from '@/lib/i18n'
import { SLOT_LABEL_KEY, SlotCell } from './SlotCell'

// minmax(0, …): a grid column otherwise refuses to shrink below its longest
// unbroken word, which is how one long title squashed every other column.
const GRID = 'md:grid md:grid-cols-[6.5rem_minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] md:items-center md:gap-x-4'
const CAPTION = 'text-[10px] font-semibold uppercase tracking-[0.08em] md:text-[11px]'
// Popovers open toward the middle of the board, so the outer columns stay on screen.
const ALIGN = ['start', 'center', 'end'] as const

type Viewer = { profileId: string; isAdmin: boolean }
type Actions = {
  onRequest: (eventId: string, label: SlotLabel) => void
  onWithdraw: (eventId: string, label: SlotLabel, approved: boolean) => void
  busyKey: string | null
}

function EventRow({
  event, last, viewer, now, actions,
}: {
  event: RoleEvent
  last: boolean
  viewer: Viewer
  now: number
  actions: Actions
}) {
  const { t, lang } = useLanguage()
  const byLabel = new Map(event.slots.map((s) => [s.label, s]))
  const past = new Date(event.end_time).getTime() <= now
  const started = now >= new Date(event.start_time).getTime()
  const today = formatDate(event.start_time) === formatDate(new Date(now).toISOString())
  return (
    <div
      className={`rounded-container border p-3.5 md:rounded-none md:border-x-0 md:border-t-0 md:px-5 md:py-3.5 ${last ? 'md:border-b-0' : ''} ${GRID} ${past ? 'opacity-60' : ''}`}
      style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}
      data-testid="role-event"
    >
      <div className="flex items-baseline gap-2.5 md:flex-col md:items-start md:gap-0.5">
        <span className="whitespace-nowrap text-[15px] font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
          {formatWeekdayShort(event.start_time, lang)} {formatTime(event.start_time)}
        </span>
        <span className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
          {formatDayMonth(event.start_time)}
          {today && <> · <strong className="font-semibold" style={{ color: 'var(--status-alert-fg)' }}>{t('cal.today')}</strong></>}
        </span>
      </div>
      <div className="mt-1 min-w-0 md:mt-0">
        <Link
          href={`/calendar?event=${event.id}`}
          className="block truncate text-[15px] font-semibold hover:underline md:text-sm"
          style={{ color: 'var(--text-primary)' }}
        >
          {event.title}
        </Link>
        {event.location && (
          <p className="truncate text-xs" style={{ color: 'var(--text-secondary)' }}>{event.location}</p>
        )}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 border-t pt-3 md:contents" style={{ borderColor: 'var(--border-default)' }}>
        {SLOT_LABELS.map((label, i) => {
          const slot = byLabel.get(label)
          return (
            <div key={label} className="flex min-w-0 flex-col gap-1.5">
              <span className={`${CAPTION} md:hidden`} style={{ color: 'var(--text-secondary)' }}>{t(SLOT_LABEL_KEY[label])}</span>
              <div className="flex min-h-11 min-w-0 items-center md:min-h-[34px]">
                {slot ? (
                  <SlotCell
                    slot={slot}
                    state={slotState(event, slot, viewer, now)}
                    started={started}
                    align={ALIGN[i]}
                    busy={actions.busyKey === `${event.id}:${label}`}
                    onRequest={() => actions.onRequest(event.id, label)}
                    onWithdraw={() => actions.onWithdraw(event.id, label, slot.holder?.profileId === viewer.profileId)}
                  />
                ) : (
                  <span aria-label={t('event.roles.notUsed')} style={{ color: 'var(--text-tertiary)' }}>—</span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function WeekBand({ group }: { group: WeekGroup }) {
  const { t } = useLanguage()
  const gaps = group.gaps === 0
    ? t('event.roles.allFilled')
    : t(group.gaps === 1 ? 'event.roles.gaps.one' : 'event.roles.gaps.other').replace('{{n}}', String(group.gaps))
  return (
    <div
      className="flex items-baseline gap-2.5 px-1 md:border-b md:bg-[var(--bg-card-raised)] md:px-5 md:py-2"
      style={{ borderColor: 'var(--border-default)' }}
    >
      <h3 className="text-[13px] font-bold" style={{ color: 'var(--text-primary)' }}>
        {t('event.roles.week').replace('{{n}}', String(group.week))}
      </h3>
      <span className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
        {formatDayMonth(group.mondayIso)} – {formatDayMonth(group.sundayIso)}
      </span>
      {group.current && (
        <span className="text-[11px] font-semibold uppercase tracking-[0.04em]" style={{ color: 'var(--status-alert-fg)' }}>
          {t('event.roles.thisWeek')}
        </span>
      )}
      <span className="ml-auto text-xs" style={{ color: 'var(--text-secondary)' }}>{gaps}</span>
    </div>
  )
}

function BoardTable({ events, viewer, now, actions }: { events: RoleEvent[]; viewer: Viewer; now: number; actions: Actions }) {
  const { t } = useLanguage()
  const headers: TranslationKey[] = [
    'event.roles.col.when', 'event.roles.col.event',
    'event.roles.label.host', 'event.roles.label.speaker', 'event.roles.label.products',
  ]
  const groups = weekGroups(events, now)
  const lastId = events[events.length - 1]?.id
  return (
    <div
      className="flex flex-col gap-5 md:gap-0 md:overflow-hidden md:rounded-container md:border md:bg-[var(--bg-card)]"
      style={{ borderColor: 'var(--border-default)' }}
    >
      <div
        className={`hidden px-5 pt-3 pb-2.5 md:border-b ${CAPTION} ${GRID}`}
        style={{ color: 'var(--text-secondary)', borderColor: 'var(--border-default)' }}
      >
        {headers.map((h) => <span key={h} className="truncate">{t(h)}</span>)}
      </div>
      {groups.map((g) => (
        <section key={g.key} className="flex flex-col gap-2.5 md:gap-0">
          <WeekBand group={g} />
          {g.events.map((e) => (
            <EventRow key={e.id} event={e} last={e.id === lastId} viewer={viewer} now={now} actions={actions} />
          ))}
        </section>
      ))}
    </div>
  )
}

export function RoleBoard({
  events, viewer, currentTime, periodControls,
}: {
  events: RoleEvent[]
  viewer: Viewer
  currentTime: string
  /** Year and quarter pickers, on the left of the filter row. */
  periodControls?: React.ReactNode
}) {
  const { t } = useLanguage()
  const router = useRouter()
  const now = new Date(currentTime).getTime()
  const [filter, setFilter] = useState<BoardFilter>('all')
  const [showEarlier, setShowEarlier] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const request = useMutation({
    mutationFn: ({ eventId, label }: { eventId: string; label: SlotLabel }) =>
      apiClient(`/api/events/${eventId}/request-role`, { method: 'POST', body: JSON.stringify({ role_label: label }) }),
    onMutate: ({ eventId, label }) => setBusyKey(`${eventId}:${label}`),
    onSuccess: () => toast.success(t('event.roles.requestSent')),
    // Same codes and messages as the calendar popup (EventPopup.tsx).
    onError: (err: unknown) => {
      const code = err instanceof ApiError ? err.code : undefined
      const key: TranslationKey = code === 'role_window_closed' ? 'cal.roleWindowClosed'
        : code === 'event_cancelled' ? 'cal.eventCancelled'
        : code === 'slot_filled' ? 'cal.roleSlotFilled'
        : code === 'already_requested' ? 'cal.roleAlreadyRequested'
        : code === 'state_changed' ? 'cal.roleStateChanged'
        : 'cal.requestRoleError'
      toast.error(t(key))
    },
    // Success or not, the board may be stale: the page is server-rendered.
    onSettled: () => {
      setBusyKey(null)
      router.refresh()
    },
  })

  // Withdrawing a request and giving up a role are the same call: the route
  // cancels the caller's pending or approved row (2608-DEV-749).
  const withdraw = useMutation({
    mutationFn: ({ eventId }: { eventId: string; label: SlotLabel; approved: boolean }) =>
      apiClient(`/api/events/${eventId}/request-role`, { method: 'DELETE' }),
    onMutate: ({ eventId, label }) => setBusyKey(`${eventId}:${label}`),
    onSuccess: (_data, { approved }) => toast.success(t(approved ? 'cal.cancelRoleSuccess' : 'event.roles.withdrawn')),
    onError: (err: unknown) => {
      const code = err instanceof ApiError ? err.code : undefined
      toast.error(t(code === 'role_window_closed' ? 'cal.roleWindowClosed'
        : code === 'nothing_to_cancel' ? 'cal.cancelRoleGone'
        : 'cal.cancelRoleError'))
    },
    onSettled: () => {
      setBusyKey(null)
      router.refresh()
    },
  })

  const actions: Actions = {
    onRequest: (eventId, label) => request.mutate({ eventId, label }),
    onWithdraw: (eventId, label, approved) => withdraw.mutate({ eventId, label, approved }),
    busyKey,
  }

  const counts = filterCounts(events, viewer.profileId)
  const visible = events.filter((e) => matchesFilter(e, filter, viewer.profileId))
  const { shown, earlier } = splitBoard(visible, now)
  const filters: [BoardFilter, TranslationKey][] = [
    ['all', 'event.roles.filter.all'], ['open', 'event.roles.filter.open'], ['mine', 'event.roles.filter.mine'],
  ]

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-3 md:flex-row md:items-center md:justify-between">
        {periodControls}
        <ToggleGroup
          type="single"
          value={filter}
          onValueChange={(v) => { if (v) setFilter(v as BoardFilter) }}
          className="flex-wrap justify-start gap-2"
          aria-label={t('event.roles.filter.all')}
        >
          {filters.map(([value, key]) => (
            <ToggleGroupItem
              key={value}
              value={value}
              className="h-11 gap-2 border px-3 text-[13px] hover:opacity-100 hover:bg-[var(--hover-surface)] md:h-[34px] bg-[var(--bg-card)] text-[var(--text-primary)] border-[var(--border-default)] data-[state=on]:bg-[var(--hover-surface)] data-[state=on]:text-[var(--text-primary)] data-[state=on]:border-[var(--text-secondary)]"
            >
              {t(key)}
              <span className="font-medium tabular-nums opacity-80">{counts[value]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {events.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('event.rolesEmpty')}</p>
      ) : visible.length === 0 ? (
        <p className="py-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>{t('event.roles.filterEmpty')}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <BoardTable events={shown} viewer={viewer} now={now} actions={actions} />
          {earlier.length > 0 && (
            <div className="flex flex-col gap-4">
              <button
                type="button"
                className="flex min-h-11 items-center gap-2 self-start text-[13px] font-medium hover:underline md:min-h-0"
                style={{ color: 'var(--text-secondary)' }}
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier((v) => !v)}
              >
                <ChevronDown aria-hidden className={`size-3.5 transition-transform ${showEarlier ? 'rotate-180' : ''}`} strokeWidth={2.2} />
                {t('event.roles.earlier').replace('{{n}}', String(earlier.length))}
              </button>
              {showEarlier && <BoardTable events={earlier} viewer={viewer} now={now} actions={actions} />}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
