import Image from 'next/image'
import Link from 'next/link'

/**
 * The logo and wordmark, linking to the home page. 2612-DEV-1080: every page
 * without the site header (ticket pages, /bp, sign-in, errors) shows this so
 * no page is a dead end.
 */
export function BrandLink({ label, size = 'sm' }: { label: string; size?: 'sm' | 'lg' }) {
  const px = size === 'lg' ? 52 : 32
  return (
    <Link
      href="/"
      aria-label={label}
      data-testid="brand-home"
      className={`interactive inline-flex items-center ${size === 'lg' ? 'flex-col gap-3' : 'gap-2.5'}`}
    >
      <Image src="/logo.png" alt="" width={px} height={px} className="rounded-full" />
      <span
        className={`font-display font-bold tracking-tight ${size === 'lg' ? 'text-xl' : 'text-base'}`}
        style={{ color: 'var(--logo-text)' }}
      >
        TEAMENJOY<span style={{ color: 'var(--brand-crimson)' }}>VD</span>
      </span>
    </Link>
  )
}

/** A quiet text link home, for the foot of a page without the site header. */
export function BackToSite({ label }: { label: string }) {
  return (
    <Link
      href="/"
      data-testid="back-to-site"
      className="interactive inline-block text-sm font-semibold py-2"
      style={{ color: 'var(--text-secondary)' }}
    >
      ← {label}
    </Link>
  )
}
