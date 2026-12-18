import Link from 'next/link'
import { t } from '@/lib/i18n'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'
import { BrandLink } from '@/components/layout/BrandLink'

/**
 * 2612-DEV-1080: an unknown address, or a page that calls notFound(), used to
 * get Next's bare default with no way back. This one leads home.
 */
export default async function NotFound() {
  const lang = await getLangFromCookies()
  return (
    <main
      className="min-h-screen flex flex-col items-center justify-center px-6 text-center"
      style={{ backgroundColor: 'var(--bg-global)' }}
    >
      <div className="mb-8">
        <BrandLink label={t('nav.backToSite', lang)} />
      </div>
      <h1 className="font-display text-xl font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>
        {t('error.notFoundTitle', lang)}
      </h1>
      <p className="text-sm mb-6 max-w-xs" style={{ color: 'var(--text-secondary)' }}>
        {t('error.notFoundDesc', lang)}
      </p>
      <Link
        href="/"
        data-testid="back-to-site"
        className="inline-flex items-center justify-center px-5 rounded-xl text-sm font-semibold text-on-accent hover:opacity-90 transition-opacity"
        style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}
      >
        {t('nav.backToSite', lang)}
      </Link>
    </main>
  )
}
