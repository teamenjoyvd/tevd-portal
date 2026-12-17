'use client'

import Link from 'next/link'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { formatWeekdayLong, formatDate, formatTime } from '@/lib/format'
import type { NextEvent, Places, TodoKey } from '@/lib/server/admin-todo'
import { useAdminTodo } from './AdminNav'

const strong = { color: 'var(--text-primary)' }
const soft = { color: 'var(--text-secondary)' }
const card = { backgroundColor: 'var(--bg-global)', border: '1px solid var(--border-default)' }

function PlacesLine({ label, places }: { label: string; places: Places }) {
  const { t } = useLanguage()
  const value = places.capacity === null
    ? String(places.taken)
    : t('admin.home.of').replace('{{taken}}', String(places.taken)).replace('{{capacity}}', String(places.capacity))
  const share = places.capacity ? Math.min(100, Math.round((places.taken / places.capacity) * 100)) : 0
  return (
    <div className="min-w-0">
      <p className="text-xs" style={soft}>{label}</p>
      <p className="text-lg font-semibold" style={strong}>{value}</p>
      {places.capacity !== null && places.capacity > 0 && (
        <div className="h-1.5 rounded-full mt-1" style={{ backgroundColor: 'var(--border-default)' }}>
          <div className="h-1.5 rounded-full" style={{ width: `${share}%`, backgroundColor: 'var(--brand-forest)' }} />
        </div>
      )}
    </div>
  )
}

function NextEventCard({ next }: { next: NextEvent }) {
  const { lang, t } = useLanguage()
  return (
    <div className="rounded-2xl p-4 md:p-5" style={card}>
      <p className="text-xs font-semibold uppercase tracking-widest mb-1" style={soft}>{t('admin.home.next')}</p>
      <p className="font-semibold text-base md:text-lg break-words" style={strong}>{next.title}</p>
      <p className="text-sm mb-4" style={soft}>
        {formatWeekdayLong(next.start_time, lang)}, {formatDate(next.start_time)}, {formatTime(next.start_time)}
      </p>
      <div className="grid grid-cols-2 gap-4 mb-4 max-w-md">
        {(next.online.capacity !== 0 || next.online.taken > 0) && <PlacesLine label={t('admin.home.online')} places={next.online} />}
        {next.inPerson.capacity !== null && <PlacesLine label={t('admin.home.inPerson')} places={next.inPerson} />}
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        {next.doorOpen && (
          <Link href="/admin/door" className="rounded-xl px-4 py-2.5 text-sm font-semibold text-center"
            style={{ backgroundColor: 'var(--brand-forest)', color: 'var(--on-accent)' }}>
            {t('admin.home.openDoor')}
          </Link>
        )}
        <Link href={`/admin/calendar/${next.id}`} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-center"
          style={next.doorOpen ? { border: '1px solid var(--brand-forest)', color: 'var(--text-primary)' } : { backgroundColor: 'var(--brand-forest)', color: 'var(--on-accent)' }}>
          {t('admin.home.openEvent')}
        </Link>
      </div>
    </div>
  )
}

export default function AdminHome() {
  const { t } = useLanguage()
  const { data, isPending, isError } = useAdminTodo()

  return (
    <div className="max-w-3xl space-y-6">
      <h1 className="font-display text-2xl font-semibold" style={strong}>{t('admin.home.title')}</h1>

      {isError && <p className="text-sm" role="alert" style={{ color: 'var(--brand-crimson)' }}>{t('admin.home.loadFailed')}</p>}
      {isPending && <div className="h-40 rounded-2xl animate-pulse" style={card} />}

      {data && (data.next
        ? <NextEventCard next={data.next} />
        : <p className="text-sm" style={soft}>{t('admin.home.noNext')}</p>)}

      {data && (
        <section>
          <h2 className="text-sm font-semibold mb-2" style={strong}>{t('admin.home.waiting')}</h2>
          {data.items.length === 0 ? (
            <p className="text-sm rounded-2xl p-4" style={{ ...card, ...soft }}>{t('admin.home.allDone')}</p>
          ) : (
            <ul className="rounded-2xl overflow-hidden" style={card}>
              {data.items.map((item, i) => (
                <li key={item.key} style={i > 0 ? { borderTop: '1px solid var(--border-default)' } : undefined}>
                  <Link href={item.href} className="flex items-center justify-between gap-3 px-4 py-3 hover:opacity-80">
                    <span className="text-sm font-semibold min-w-0 break-words" style={strong}>
                      {t(`admin.home.item.${item.key satisfies TodoKey}`)}
                    </span>
                    <span className="flex items-center gap-3 flex-shrink-0">
                      <span className="inline-flex min-w-[1.5rem] justify-center rounded-full px-2 text-xs font-bold leading-6"
                        style={{ backgroundColor: 'var(--brand-forest)', color: 'var(--on-accent)' }}>
                        {item.count}
                      </span>
                      <span className="text-sm font-semibold underline" style={{ color: 'var(--text-primary)' }}>{t('admin.home.open')}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
