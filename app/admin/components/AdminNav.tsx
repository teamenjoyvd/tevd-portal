'use client'

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { ADMIN_HOME, ADMIN_SECTIONS, ADMIN_SETTINGS, adminSectionFor, isUnder, type AdminSection } from '@/lib/nav'
import { fetchJson } from '@/lib/utils/fetchJson'
import type { AdminTodo } from '@/lib/server/admin-todo'
import { useLanguage } from '@/lib/hooks/useLanguage'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

/** Shared with AdminHome, so the badge and the list are one request. */
export const ADMIN_TODO_KEY = ['admin-todo'] as const

export function useAdminTodo() {
  return useQuery<AdminTodo>({
    queryKey: ADMIN_TODO_KEY,
    queryFn: () => fetchJson<AdminTodo>('/api/admin/todo'),
    staleTime: 60_000,
  })
}

/** The sections a phone shows in its bottom bar; the rest go under More. */
const PHONE_BAR: AdminSection['key'][] = ['home', 'events', 'trips', 'people']

const muted = 'rgba(var(--white-rgb), 0.7)'
const faint = 'rgba(var(--white-rgb), 0.35)'
const activeBg = 'rgba(var(--white-rgb), 0.10)'

function Badge({ count, label }: { count: number; label: string }) {
  if (count <= 0) return null
  return (
    <span
      aria-label={label}
      className="ml-1.5 inline-flex min-w-[1.25rem] justify-center rounded-full px-1.5 text-[11px] font-bold leading-5"
      style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-primary)' }}
    >
      {count}
    </span>
  )
}

const ICONS: Record<AdminSection['key'] | 'more', ReactNode> = {
  home: <path d="M3 11l9-8 9 8v10H3z" />,
  events: <path d="M3 5h18v16H3zM3 10h18M8 2v5M16 2v5" />,
  trips: <path d="M2 16l20-8-7 13-3-6-6-2z" />,
  people: <path d="M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-1a6 6 0 0112 0v1M16 3.5a4 4 0 010 7M22 21v-1a6 6 0 00-4-5.6" />,
  money: <path d="M3 6h18v12H3zM12 15a3 3 0 100-6 3 3 0 000 6z" />,
  website: <path d="M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />,
  more: <path d="M3 6h18M3 12h18M3 18h18" />,
}

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mx-auto mb-0.5">
      {ICONS[name]}
    </svg>
  )
}

export default function AdminNav() {
  const pathname = usePathname() ?? ADMIN_HOME
  const [moreOpen, setMoreOpen] = useState(false)
  const { lang, t } = useLanguage()
  const { data: todo } = useAdminTodo()

  const current = adminSectionFor(pathname)
  const onSettings = isUnder(pathname, ADMIN_SETTINGS.href)
  const waiting = todo?.total ?? 0
  const waitingLabel = t('admin.nav.waiting').replace('{{count}}', String(waiting))
  const subPages = current && current.pages.length > 1 ? current.pages : []
  const moreSections = ADMIN_SECTIONS.filter(s => !PHONE_BAR.includes(s.key))
  const moreActive = onSettings || (current !== null && !PHONE_BAR.includes(current.key))

  return (
    <>
      {/* ── Top bar ─────────────────────────────────────────────────── */}
      <div style={{ backgroundColor: 'var(--brand-forest)' }}>
        <div className="max-w-[1440px] mx-auto px-4 md:px-6 lg:px-8 h-12 lg:h-14 flex items-center gap-1">
          <span className="text-xs font-bold tracking-widest uppercase pr-3 flex-shrink-0" style={{ color: faint }}>
            {t('nav.admin')}
          </span>

          {/* Computer: every section */}
          <nav aria-label={t('admin.nav.sections')} className="hidden lg:flex items-center gap-1 flex-1">
            {ADMIN_SECTIONS.map(section => {
              const active = current?.key === section.key
              return (
                <Link
                  key={section.key}
                  href={section.href}
                  aria-current={active ? 'page' : undefined}
                  className="flex items-center px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap hover:text-on-accent"
                  style={{ color: active ? 'var(--on-accent)' : muted, backgroundColor: active ? activeBg : 'transparent' }}
                >
                  {section.labels[lang]}
                  {section.key === 'home' && <Badge count={waiting} label={waitingLabel} />}
                </Link>
              )
            })}
          </nav>

          {/* Phone: where you are */}
          <span className="lg:hidden flex-1 text-sm font-semibold truncate" style={{ color: 'var(--on-accent)' }}>
            {onSettings ? ADMIN_SETTINGS.labels[lang] : current?.labels[lang]}
          </span>

          <div className="hidden lg:flex items-center gap-1 flex-shrink-0">
            <Link
              href={ADMIN_SETTINGS.href}
              aria-current={onSettings ? 'page' : undefined}
              className="px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors hover:text-on-accent"
              style={{ color: onSettings ? 'var(--on-accent)' : muted, backgroundColor: onSettings ? activeBg : 'transparent' }}
            >
              {ADMIN_SETTINGS.labels[lang]}
            </Link>
            <Link href="/" className="flex items-center gap-1 px-3 py-1.5 text-sm font-semibold transition-colors hover:text-on-accent" style={{ color: muted }}>
              {t('admin.nav.portal')}
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </Link>
          </div>
        </div>
      </div>

      {/* ── Sub-menu: the pages of this section ─────────────────────── */}
      {subPages.length > 0 && (
        <div className="border-b" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-global)' }}>
          <nav
            aria-label={t('admin.nav.pages')}
            className="max-w-[1440px] mx-auto px-4 md:px-6 lg:px-8 flex gap-5 overflow-x-auto"
          >
            {subPages.map(page => {
              const active = isUnder(pathname, page.href)
              return (
                <Link
                  key={page.href}
                  href={page.href}
                  aria-current={active ? 'page' : undefined}
                  className="py-3 text-sm font-semibold whitespace-nowrap border-b-[3px] transition-colors"
                  style={{
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    borderColor: active ? 'var(--brand-forest)' : 'transparent',
                  }}
                >
                  {page.labels[lang]}
                </Link>
              )
            })}
          </nav>
        </div>
      )}

      {/* ── Phone: bottom bar ───────────────────────────────────────── */}
      <nav
        aria-label={t('admin.nav.sections')}
        className="lg:hidden fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        style={{ backgroundColor: 'var(--brand-forest)' }}
      >
        {ADMIN_SECTIONS.filter(s => PHONE_BAR.includes(s.key)).map(section => {
          const active = current?.key === section.key
          return (
            <Link
              key={section.key}
              href={section.href}
              aria-current={active ? 'page' : undefined}
              className="relative text-center text-[11px] font-semibold py-1"
              style={{ color: active ? 'var(--on-accent)' : muted }}
            >
              <Icon name={section.key} />
              {section.labels[lang]}
              {section.key === 'home' && waiting > 0 && (
                <span className="absolute top-0 left-[55%]"><Badge count={waiting} label={waitingLabel} /></span>
              )}
            </Link>
          )
        })}

        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger asChild>
            <button
              className="text-center text-[11px] font-semibold py-1"
              style={{ color: moreActive ? 'var(--on-accent)' : muted }}
            >
              <Icon name="more" />
              {t('admin.nav.more')}
            </button>
          </SheetTrigger>
          <SheetContent side="bottom" style={{ backgroundColor: 'var(--brand-forest)', borderColor: 'rgba(var(--white-rgb), 0.1)' }}>
            <SheetHeader>
              <SheetTitle className="text-xs font-bold tracking-widest uppercase" style={{ color: faint }}>
                {t('admin.nav.more')}
              </SheetTitle>
            </SheetHeader>
            <div className="flex flex-col gap-1 px-2 pb-6">
              {moreSections.map(section => (
                <div key={section.key} className="mb-2">
                  {section.pages.length > 1 && (
                    <p className="px-3 pt-2 pb-1 text-xs font-bold tracking-widest uppercase" style={{ color: faint }}>
                      {section.labels[lang]}
                    </p>
                  )}
                  {section.pages.map(page => {
                    const active = isUnder(pathname, page.href)
                    return (
                      <Link
                        key={page.href}
                        href={page.href}
                        onClick={() => setMoreOpen(false)}
                        aria-current={active ? 'page' : undefined}
                        className="flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-semibold"
                        style={{ color: active ? 'var(--on-accent)' : muted, backgroundColor: active ? activeBg : 'transparent' }}
                      >
                        {page.labels[lang]}
                      </Link>
                    )
                  })}
                </div>
              ))}
              <div className="my-1" style={{ borderTop: '1px solid rgba(var(--white-rgb), 0.1)' }} />
              <Link
                href={ADMIN_SETTINGS.href}
                onClick={() => setMoreOpen(false)}
                aria-current={onSettings ? 'page' : undefined}
                className="px-3 py-2.5 rounded-lg text-sm font-semibold"
                style={{ color: onSettings ? 'var(--on-accent)' : muted, backgroundColor: onSettings ? activeBg : 'transparent' }}
              >
                {ADMIN_SETTINGS.labels[lang]}
              </Link>
              <Link
                href="/"
                onClick={() => setMoreOpen(false)}
                className="px-3 py-2.5 rounded-lg text-sm font-semibold"
                style={{ color: muted }}
              >
                {t('admin.nav.portal')}
              </Link>
            </div>
          </SheetContent>
        </Sheet>
      </nav>
    </>
  )
}
