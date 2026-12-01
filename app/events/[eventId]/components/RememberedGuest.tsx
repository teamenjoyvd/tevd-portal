'use client'

import { t as translate, type TranslationKey } from '@/lib/i18n'
import type { RememberedGuest } from './remembered-guest'

/** "Registering as …" with "Not you?", shown instead of the name and email fields. */
export function KnownGuest({ guest, lang, onForget }: { guest: RememberedGuest; lang: 'en' | 'bg'; onForget: () => void }) {
  const t = (key: TranslationKey) => translate(key, lang)
  return (
    <div data-testid="known-guest" className="rounded-xl border px-3 py-3 flex items-center gap-3"
      style={{ borderColor: 'var(--border-default)' }}>
      <div className="min-w-0 flex-1">
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('tickets.guest.as')}</p>
        <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{guest.name}</p>
        <p className="text-xs break-all" style={{ color: 'var(--text-secondary)' }}>{guest.email}</p>
      </div>
      <button type="button" onClick={onForget} className="text-sm underline flex-shrink-0 min-h-11 px-1"
        style={{ color: 'var(--text-primary)' }}>
        {t('tickets.guest.notYou')}
      </button>
    </div>
  )
}

/** The opt-in tick box; unticked by default. */
export function RememberBox({ checked, lang, onChange }: { checked: boolean; lang: 'en' | 'bg'; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm cursor-pointer min-h-11" style={{ color: 'var(--text-primary)' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
      {translate('tickets.guest.remember', lang)}
    </label>
  )
}
