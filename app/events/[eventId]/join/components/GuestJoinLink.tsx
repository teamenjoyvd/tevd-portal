'use client'

import type { CSSProperties, ReactNode } from 'react'
import { recordJoinClick } from '@/lib/actions/guest-registration'

type Props = { eventId: string; token: string | undefined; href: string; className: string; style: CSSProperties; children: ReactNode }

/**
 * The Join button. It stays a real link, so the meeting opens even without
 * JavaScript or if recording the click fails; the press itself is what marks
 * "clicked join" (ADR-022), never loading the page.
 */
export function GuestJoinLink({ eventId, token, href, className, style, children }: Props) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      style={style}
      onClick={() => { void recordJoinClick({ eventId, token }).catch(() => {}) }}
    >
      {children}
    </a>
  )
}
