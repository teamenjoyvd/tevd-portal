'use client'

import { useState, useSyncExternalStore } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { toast } from '@/lib/toast'

const KEY = 'tevd-email-test-to'
const never = () => () => {}
const stored = () => {
  try { return localStorage.getItem(KEY) } catch { return null }
}

/** 2612-DEV-1070: the email on screen, to a real inbox. `own`: the admin's address, until they type another. */
export function EmailPreviewSend({ id, own }: { id: string; own: string }) {
  const remembered = useSyncExternalStore(never, stored, () => null)
  const [typed, setTyped] = useState<string | null>(null)
  const to = typed ?? remembered ?? own

  const send = useMutation({
    mutationFn: async (lang: 'bg' | 'en') => {
      const res = await fetch('/api/admin/settings/email/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, lang, to }),
      })
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? t('admin.settings.emailPreview.sendFailed', 'en'))
    },
    onSuccess: () => {
      try { localStorage.setItem(KEY, to.trim()) } catch { /* private window */ }
      toast.success(`${t('admin.settings.emailPreview.sent', 'en')} ${to.trim()}`)
    },
    onError: (err: Error) => toast.error(err.message),
  })

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="email-test-to" className="text-sm font-semibold text-text-primary">{t('admin.settings.emailPreview.sendTo', 'en')}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="email-test-to"
          type="email"
          autoComplete="email"
          value={to}
          onChange={(e) => setTyped(e.target.value)}
          className="h-10 w-full sm:w-80 rounded-lg border border-border-default bg-bg-card px-3 text-base sm:text-sm text-text-primary"
        />
        <Button variant="outline" disabled={send.isPending || to.trim() === ''} onClick={() => send.mutate('bg')}>{t('admin.settings.emailPreview.sendBg', 'en')}</Button>
        <Button variant="outline" disabled={send.isPending || to.trim() === ''} onClick={() => send.mutate('en')}>{t('admin.settings.emailPreview.sendEn', 'en')}</Button>
      </div>
    </div>
  )
}
