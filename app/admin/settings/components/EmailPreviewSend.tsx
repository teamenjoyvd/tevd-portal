'use client'

import { useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { toast } from '@/lib/toast'

type Lang = 'bg' | 'en'
const TO_KEY = 'tevd-email-test-to'
/** How many of the set this device has sent, per language, when a run stopped early. */
const doneKey = (lang: Lang) => `tevd-email-test-done-${lang}`

const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const read = (key: string) => {
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* private window */ }
  listeners.forEach((fn) => fn())
}
const useStored = (key: string) => useSyncExternalStore(subscribe, () => read(key), () => null)

async function sendOne(id: string, lang: Lang, to: string): Promise<{ stop: boolean }> {
  const res = await fetch('/api/admin/settings/email/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, lang, to }),
  })
  const body = (await res.json().catch(() => null)) as { error?: string; stop?: boolean } | null
  if (!res.ok) throw new Error(body?.error ?? t('admin.settings.emailPreview.sendFailed', 'en'))
  return { stop: body?.stop === true }
}

/**
 * 2612-DEV-1070: the email on screen, to a real inbox. 2612-DEV-1072: or the
 * whole set, one after the other while the page is open. `own`: the admin's
 * address, until they type another.
 */
export function EmailPreviewSend({ id, ids, own }: { id: string; ids: string[]; own: string }) {
  const remembered = useStored(TO_KEY)
  const done = { bg: Number(useStored(doneKey('bg')) ?? 0), en: Number(useStored(doneKey('en')) ?? 0) }
  const [typed, setTyped] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)
  const stopped = useRef(false)
  const to = typed ?? remembered ?? own
  const blocked = busy || to.trim() === ''

  async function one(lang: Lang) {
    setBusy(true)
    try {
      await sendOne(id, lang, to)
      write(TO_KEY, to.trim())
      toast.success(`${t('admin.settings.emailPreview.sent', 'en')} ${to.trim()}`)
    } catch (err) {
      toast.error((err as Error).message)
    }
    setBusy(false)
  }

  async function all(lang: Lang) {
    setBusy(true)
    stopped.current = false
    const count = (n: number) => `${n} / ${ids.length}`
    let n = done[lang] < ids.length ? done[lang] : 0
    let note = ''
    try {
      while (n < ids.length && !stopped.current && note === '') {
        setProgress(`${t('admin.settings.emailPreview.sending', 'en')} ${count(n + 1)}`)
        const { stop } = await sendOne(ids[n], lang, to)
        n++
        write(TO_KEY, to.trim())
        write(doneKey(lang), String(n % ids.length))
        if (stop && n < ids.length) note = t('admin.settings.emailPreview.limit', 'en')
      }
    } catch (err) {
      note = (err as Error).message
    }
    setProgress(`${t('admin.settings.emailPreview.sentCount', 'en')} ${count(n)}. ${note}`.trim())
    setBusy(false)
  }

  const allLabel = (lang: Lang) => {
    const key = lang === 'bg' ? 'admin.settings.emailPreview.allBg' : 'admin.settings.emailPreview.allEn'
    return !busy && done[lang] > 0 ? `${t(key, 'en')} (${t('admin.settings.emailPreview.from', 'en')} ${done[lang] + 1})` : t(key, 'en')
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="email-test-to" className="text-sm font-semibold text-text-primary">{t('admin.settings.emailPreview.sendTo', 'en')}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="email-test-to"
          type="email"
          autoComplete="email"
          value={to}
          disabled={busy}
          onChange={(e) => setTyped(e.target.value)}
          className="h-10 w-full sm:w-80 rounded-lg border border-border-default bg-bg-card px-3 text-base sm:text-sm text-text-primary"
        />
        <Button variant="outline" disabled={blocked} onClick={() => one('bg')}>{t('admin.settings.emailPreview.sendBg', 'en')}</Button>
        <Button variant="outline" disabled={blocked} onClick={() => one('en')}>{t('admin.settings.emailPreview.sendEn', 'en')}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={blocked} onClick={() => all('bg')}>{allLabel('bg')}</Button>
        <Button variant="outline" disabled={blocked} onClick={() => all('en')}>{allLabel('en')}</Button>
        {busy && progress !== null && <Button variant="ghost" onClick={() => { stopped.current = true }}>{t('admin.settings.emailPreview.stop', 'en')}</Button>}
      </div>
      <p role="status" className="text-sm text-text-secondary">{progress ?? t('admin.settings.emailPreview.allHint', 'en')}</p>
    </div>
  )
}
