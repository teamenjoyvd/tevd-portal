// ── lib/invites.ts — guest-invite status and funnel ──────────────────────────
// Shared by InvitesSection.tsx (member-facing table), InvitesBento.tsx
// (dashboard stat tile) and lib/invites-pdf.ts. The funnel is lib/journey's
// journeyFunnel (2612-DEV-938). The stage and exit come from
// event_journey (ADR-022); nothing here derives them again.

import { legacyStatus, type JourneyRow, type LegacyStatus } from './journey'

export type GuestRow = Pick<JourneyRow, 'stage' | 'exit'>

export type GuestStatus = LegacyStatus

export function guestStatus(g: GuestRow): GuestStatus {
  return legacyStatus(g)
}
