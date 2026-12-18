import type { ReactNode } from 'react'
import { t, type Lang } from '@/lib/i18n'
import { BackToSite, BrandLink } from '@/components/layout/BrandLink'

/** 2612-DEV-1080: the logo and a foot link both lead home, so these pages are never a dead end. */
export function BuyShell({ lang, title, subtitle, children }: { lang: Lang; title: string; subtitle?: string; children: ReactNode }) {
  return (
    <main className="min-h-screen px-5 pt-8 pb-8" style={{ backgroundColor: 'var(--bg-global)' }}>
      <div className="mx-auto w-full max-w-xl">
        <div className="mb-6">
          <BrandLink label={t('nav.backToSite', lang)} />
        </div>
        <h1 className="font-display text-xl font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>{title}</h1>
        {subtitle !== undefined && <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>{subtitle}</p>}
        <div className="rounded-2xl border p-5" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}>
          {children}
        </div>
        <div className="mt-6 text-center">
          <BackToSite label={t('nav.backToSite', lang)} />
        </div>
      </div>
    </main>
  )
}
