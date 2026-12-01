'use client'

import { useEffect, useState } from 'react'
import { GUEST_KEY, parseGuest, serializeGuest, type RememberedGuest } from './remembered-guest'

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * 2612-DEV-980: reads the remembered guest once after mount (never during
 * render, so the server and client HTML agree). While `known` is set the form
 * sends it instead of its fields. `keep` stores or forgets the person who
 * registered, according to the tick box.
 */
export function useRememberedGuest(active: boolean) {
  const [known, setKnown] = useState<RememberedGuest | null>(null)
  const [remember, setRemember] = useState(false)

  useEffect(() => {
    if (!active) return
    const guest = parseGuest(storage()?.getItem(GUEST_KEY) ?? null, Date.now())
    if (guest === null) {
      storage()?.removeItem(GUEST_KEY)
      return
    }
    setKnown(guest)
    setRemember(true)
  }, [active])

  const keep = (guest: RememberedGuest) => {
    if (!active) return
    if (remember) storage()?.setItem(GUEST_KEY, serializeGuest(guest, Date.now()))
    else storage()?.removeItem(GUEST_KEY)
  }

  const forget = () => {
    storage()?.removeItem(GUEST_KEY)
    setKnown(null)
    setRemember(false)
  }

  return { known, remember, setRemember, keep, forget }
}
