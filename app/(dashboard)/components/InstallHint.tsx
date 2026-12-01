'use client'

// 2612-DEV-978: a small, dismissible offer to install the portal as an app.
// Shown on phones only (md:hidden), until it is dismissed or the app is installed.

import { useEffect, useState } from 'react'
import Image from 'next/image'
import { Share, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { INSTALL_DISMISSED_KEY, installKind, type InstallKind } from './install-hint'

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

function readDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

function writeDismissed() {
  try {
    localStorage.setItem(INSTALL_DISMISSED_KEY, '1')
  } catch {
    // Private mode: it shows again next time, which is harmless.
  }
}

export default function InstallHint() {
  const { t } = useLanguage()
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null)
  const [kind, setKind] = useState<InstallKind>(null)

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    const decide = (hasPrompt: boolean) =>
      setKind(installKind({ standalone, dismissed: readDismissed(), hasPrompt, userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints }))
    decide(false)

    const onPrompt = (e: Event) => {
      e.preventDefault()
      setPrompt(e as InstallPromptEvent)
      decide(true)
    }
    const onInstalled = () => {
      writeDismissed()
      setKind(null)
    }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (kind === null) return null

  const dismiss = () => {
    writeDismissed()
    setKind(null)
  }

  const install = async () => {
    if (prompt === null) return
    await prompt.prompt()
    const { outcome } = await prompt.userChoice
    setPrompt(null)
    if (outcome === 'accepted') dismiss()
  }

  return (
    <div
      role="region"
      aria-label={t('home.install.title')}
      data-testid="install-hint"
      className="md:hidden fixed inset-x-3 z-40 rounded-2xl border p-4 flex gap-3 items-start"
      style={{
        bottom: 'calc(env(safe-area-inset-bottom) + 0.75rem)',
        backgroundColor: 'var(--bg-card)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--shadow-modal)',
      }}
    >
      <Image src="/icons/icon-192.png" alt="" width={40} height={40} className="rounded-xl flex-shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('home.install.title')}</p>
        {kind === 'ios' ? (
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
            {t('home.install.iosBefore')} <Share aria-label={t('home.install.share')} className="inline h-3.5 w-3.5 align-text-bottom" />{' '}
            {t('home.install.iosAfter')}
          </p>
        ) : (
          <>
            <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('home.install.body')}</p>
            <Button size="sm" className="mt-3" onClick={install}>{t('home.install.button')}</Button>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('home.install.dismiss')}
        className="flex-shrink-0 rounded-full p-1"
        style={{ color: 'var(--text-secondary)' }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
