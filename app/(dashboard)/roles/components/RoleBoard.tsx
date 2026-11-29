'use client'

/**
 * [2611-DEV-843] The quarter view of /roles: which events still need a host,
 * speaker or products person, who holds the rest, and a Request button on the
 * open slots the viewer can ask for. Rules live in lib/roles/board.ts.
 *
 * One responsive layout: each event is a card under md and a grid row from md
 * up, from the same markup, so the two can never drift apart. One table, a
 * narrow week column first (2611-DEV-845).
 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient, ApiError } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { formatTime, formatWeekdayDayMonth } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  boardRows, matchesFilter, slotState, splitBoard,
  type BoardFilter, type BoardRow, type SlotState,
} from '@/lib/roles/board'
import { SLOT_LABELS, type RoleEvent, type SlotLabel } from '@/lib/roles/types'
import type { TranslationKey } from '@/lib/i18n'

const SLOT_LABEL_KEY: Record<SlotLabel, TranslationKey> = {
  HOST: 'event.roles.label.host',
  SPEAKER: 'event.roles.label.speaker',
  PRODUCTS: 'event.roles.label.products',
}

// minmax(0, …): a grid column otherwise refuses to shrink below its longest
// unbroken word, which is how one long title squashed every other column.
// The narrow first column is the ISO week (2611-DEV-845).
const GRID = 'md:grid md:grid-cols-[2.75rem_minmax(0,2fr)_minmax(0,1.1fr)_repeat(3,minmax(0,1fr))] md:items-center md:gap-3'

type Viewer = { profileId: string; isAdmin: boolean }

function Pill({ tone, children }: { tone: 'alert' | 'success' | 'pending'; children: React.ReactNode }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap"
      style={{ backgroundColor: `var(--status-${tone}-bg)`, color: `var(--status-${tone}-fg)` }}
    >
      {children}
    </span>
  )
}

function SlotValue({
  state, roleName, onRequest, requesting,
}: {
  state: SlotState
  roleName: string
  onRequest: () => void
  requesting: boolean
}) {
  const { t } = useLanguage()
  if (state.kind === 'mine') return <Pill tone="success">{t('event.roles.you')}</Pill>
  if (state.kind === 'requested') return <Pill tone="pending">{t('event.roles.requested')}</Pill>
  if (state.kind === 'filled') {
    return <span className="block truncate font-medium" style={{ color: 'var(--text-primary)' }}>{state.name}</span>
  }
  if (!state.canRequest) return <Pill tone="alert">{t('event.slot.open')}</Pill>
  // 2611-DEV-849: the Open pill itself is the control; the + marks it as one.
  // min-h-8 keeps the tap target usable at 390px without a second button.
  const label = t('event.roles.requestSlot').replace('{{role}}', roleName)
  return (
    <Button
      variant="ghost"
      className="h-auto min-h-8 gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap hover:brightness-95"
      style={{ backgroundColor: 'var(--status-alert-bg)', color: 'var(--status-alert-fg)' }}
      onClick={onRequest}
      disabled={requesting}
      aria-label={label}
      title={label}
    >
      {t('event.slot.open')}
      <Plus aria-hidden className="size-3" strokeWidth={3} />
    </Button>
  )
}

function EventRow({
  row, isFirst, past, viewer, now, onRequest, pendingKey,
}: {
  row: BoardRow
  isFirst: boolean
  past: boolean
  viewer: Viewer
  now: number
  onRequest: (eventId: string, label: SlotLabel) => void
  pendingKey: string | null
}) {
  const { t, lang } = useLanguage()
  const { event, week, firstOfWeek } = row
  const weekLabel = t('event.roles.weekShort').replace('{{n}}', String(week))
  const byLabel = new Map(event.slots.map((s) => [s.label, s]))
  // A new week gets a heavier rule above it; the table's first row has none.
  const rule = isFirst ? 'md:border-t-0' : firstOfWeek ? 'md:border-t-2' : 'md:border-t'
  return (
    <div
      className={`rounded-2xl border p-4 md:rounded-none md:border-x-0 md:border-b-0 md:px-4 md:py-3 ${rule} ${GRID} ${past ? 'opacity-60' : ''}`}
      style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}
      data-testid="role-event"
    >
      <span className="hidden md:block text-xs font-semibold tabular-nums" style={{ color: 'var(--text-secondary)' }}>
        {firstOfWeek ? weekLabel : ''}
      </span>
      <Link
        href={`/calendar?event=${event.id}`}
        className="block truncate text-sm font-semibold hover:underline"
        style={{ color: 'var(--text-primary)' }}
      >
        {event.title}
      </Link>
      <p className="mt-0.5 mb-3 text-xs md:m-0" style={{ color: 'var(--text-secondary)' }}>
        <span className="md:hidden">{weekLabel} · </span>
        {formatWeekdayDayMonth(event.start_time, lang)} · {formatTime(event.start_time)}
      </p>
      <div className="flex flex-col gap-2 md:contents">
        {SLOT_LABELS.map((label) => {
          const slot = byLabel.get(label)
          return (
            <div
              key={label}
              className={`${slot ? 'flex' : 'hidden'} items-center justify-between gap-3 text-xs md:block md:min-w-0`}
            >
              <span
                className="text-[10px] font-semibold tracking-widest uppercase md:hidden"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t(SLOT_LABEL_KEY[label])}
              </span>
              {slot ? (
                <SlotValue
                  state={slotState(event, slot, viewer, now)}
                  roleName={t(SLOT_LABEL_KEY[label])}
                  onRequest={() => onRequest(event.id, label)}
                  requesting={pendingKey === `${event.id}:${label}`}
                />
              ) : null /* no such slot on this event: an empty cell on desktop, no row on mobile */}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function BoardTable({
  events, viewer, now, onRequest, pendingKey,
}: {
  events: RoleEvent[]
  viewer: Viewer
  now: number
  onRequest: (eventId: string, label: SlotLabel) => void
  pendingKey: string | null
}) {
  const { t } = useLanguage()
  const headers: TranslationKey[] = [
    'event.roles.col.week', 'event.roles.col.event', 'event.roles.col.when',
    'event.roles.label.host', 'event.roles.label.speaker', 'event.roles.label.products',
  ]
  return (
    <div
      className="flex flex-col gap-3 md:gap-0 md:overflow-hidden md:rounded-2xl md:border"
      style={{ borderColor: 'var(--border-default)' }}
    >
      <div
        className={`hidden px-4 py-2.5 text-[10px] font-semibold uppercase tracking-widest md:border-b ${GRID}`}
        style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-card-raised)', borderColor: 'var(--border-default)' }}
      >
        {headers.map((h) => <span key={h} className="truncate">{t(h)}</span>)}
      </div>
      {boardRows(events).map((row, i) => (
        <EventRow
          key={row.event.id}
          row={row}
          isFirst={i === 0}
          past={new Date(row.event.end_time).getTime() <= now}
          viewer={viewer}
          now={now}
          onRequest={onRequest}
          pendingKey={pendingKey}
        />
      ))}
    </div>
  )
}

export function RoleBoard({
  events, viewer, currentTime,
}: {
  events: RoleEvent[]
  viewer: Viewer
  currentTime: string
}) {
  const { t } = useLanguage()
  const router = useRouter()
  const now = new Date(currentTime).getTime()
  const [filter, setFilter] = useState<BoardFilter>('all')
  const [showEarlier, setShowEarlier] = useState(false)
  const [pendingKey, setPendingKey] = useState<string | null>(null)

  const request = useMutation({
    mutationFn: ({ eventId, label }: { eventId: string; label: SlotLabel }) =>
      apiClient(`/api/events/${eventId}/request-role`, { method: 'POST', body: JSON.stringify({ role_label: label }) }),
    onMutate: ({ eventId, label }) => setPendingKey(`${eventId}:${label}`),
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
      setPendingKey(null)
      router.refresh()
    },
  })
  const onRequest = (eventId: string, label: SlotLabel) => request.mutate({ eventId, label })

  const visible = events.filter((e) => matchesFilter(e, filter, viewer.profileId))
  const { shown, earlier } = splitBoard(visible, now)

  return (
    <div>
      <ToggleGroup
        type="single"
        value={filter}
        onValueChange={(v) => { if (v) setFilter(v as BoardFilter) }}
        className="mb-5 justify-start"
        aria-label={t('event.roles.filter.all')}
      >
        <ToggleGroupItem value="all" className="px-3">{t('event.roles.filter.all')}</ToggleGroupItem>
        <ToggleGroupItem value="open" className="px-3">{t('event.roles.filter.open')}</ToggleGroupItem>
        <ToggleGroupItem value="mine" className="px-3">{t('event.roles.filter.mine')}</ToggleGroupItem>
      </ToggleGroup>

      {events.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('event.rolesEmpty')}</p>
      ) : visible.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('event.roles.filterEmpty')}</p>
      ) : (
        <div className="flex flex-col gap-6">
          <BoardTable events={shown} viewer={viewer} now={now} onRequest={onRequest} pendingKey={pendingKey} />
          {earlier.length > 0 && (
            <div>
              <button
                type="button"
                className="text-xs font-semibold hover:underline"
                style={{ color: 'var(--text-secondary)' }}
                aria-expanded={showEarlier}
                onClick={() => setShowEarlier((v) => !v)}
              >
                {showEarlier ? '▾' : '▸'} {t('event.roles.earlier').replace('{{n}}', String(earlier.length))}
              </button>
              {showEarlier && (
                <div className="mt-4">
                  <BoardTable events={earlier} viewer={viewer} now={now} onRequest={onRequest} pendingKey={pendingKey} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
