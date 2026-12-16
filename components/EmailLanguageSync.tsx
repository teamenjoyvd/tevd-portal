'use client'

import { useEffect } from 'react'
import { useAuth } from '@clerk/nextjs'
import { useLang } from '@/lib/context/LangProvider'

const KEY = 'tevd-email-lang'

/**
 * 2612-DEV-1062: tells the server which language a signed-in member uses, so
 * their emails match. Once per browser, member and language: a later visit in
 * the same language sends nothing.
 */
export default function EmailLanguageSync() {
  const { isSignedIn, userId } = useAuth()
  const { lang } = useLang()

  useEffect(() => {
    if (!isSignedIn || !userId) return
    const value = `${userId}:${lang}`
    try {
      if (localStorage.getItem(KEY) === value) return
    } catch {
      return // No storage: nothing to say "already sent", so do not send on every page.
    }
    fetch('/api/profile/language', { method: 'POST' })
      .then((res) => {
        if (res.ok) localStorage.setItem(KEY, value)
      })
      .catch(() => {})
  }, [isSignedIn, userId, lang])

  return null
}
