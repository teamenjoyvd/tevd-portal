// ── lib/invites.ts — guest-invite status and funnel ──────────────────────────
// Shared by InvitesSection.tsx (member-facing table), InvitesBento.tsx
// (dashboard stat tile) and lib/invites-pdf.ts. The stage and exit come from
// event_journey (ADR-022); nothing here derives them again.

import { legacyStatus, type JourneyRow, type LegacyStatus } from './journey'

export type GuestRow = Pick<JourneyRow, 'stage' | 'exit'>

export type GuestStatus = LegacyStatus

export function guestStatus(g: GuestRow): GuestStatus {
  return legacyStatus(g)
}

export type Funnel = { registrations: number; confirmed: number; attended: number }

export function computeFunnel(guests: GuestRow[]): Funnel {
  return guests.reduce<Funnel>(
    (acc, g) => {
      acc.registrations++
      const s = guestStatus(g)
      if (s === 'confirmed' || s === 'attended') acc.confirmed++
      if (s === 'attended') acc.attended++
      return acc
    },
    { registrations: 0, confirmed: 0, attended: 0 },
  )
}
