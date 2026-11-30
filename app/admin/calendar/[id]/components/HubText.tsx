'use client'

import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'

/** A translated string inside the server-rendered hub page. */
export function HubText({ k }: { k: TranslationKey }) {
  const { t } = useLanguage()
  return <>{t(k)}</>
}
