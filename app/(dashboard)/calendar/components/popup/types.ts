import type { Exit, Stage } from '@/lib/journey'
import type { ViewerTicket } from '@/lib/server/tickets/viewer'
export type CallerRequest = {
  id: string
  role_label: string
  // 'cancelled' (2608-DEV-749) is in the union because the type mirrors the
  // registration_status enum, but /api/events/[id] deliberately never sends a
  // cancelled row as caller_request — see that route's callerReq filter.
  status: 'pending' | 'approved' | 'denied' | 'cancelled'
}

export type PendingProfile = {
  profile_id: string
  first_name: string | null
  last_name: string | null
}

export type RoleSlot = {
  role_label: string
  status: 'open' | 'contested' | 'filled'
  assigned_profile: { first_name: string | null; last_name: string | null } | null
  pending_profiles: PendingProfile[]
  caller_request: CallerRequest | null
}

// One row of /api/events/[id]/registrations — the shape returned by
// event_journey (2611-DEV-896; tiering from 2608-DEV-709). Covers members and
// guests alike; `is_member` says which.
export type EventRegistration = {
  id: string
  registrant: string
  // NULL on member rows unless the viewer is an admin (event_journey masks it).
  email: string | null
  profile_id: string | null
  is_member: boolean
  /** pending | confirmed | attended | cancelled, mapped from stage and exit. */
  status: string
  /** admission = a ticket admission; registration = a legacy guest registration. */
  source: 'admission' | 'registration'
  pass_id: string | null
  mode: 'online' | 'in_person' | null
  /** ADR-022 journey stage and exit, computed by event_journey. */
  stage: Stage
  exit: Exit | null
  share_link_id: string | null
  email_sent_at: string | null
  email_delivered_at: string | null
  email_bounced_at: string | null
  join_clicked_at: string | null
  left_at: string | null
  participated_minutes: number | null
  /** report = Zoom's report; webhook = estimated (2612-DEV-923). */
  participation_source: 'report' | 'webhook' | null
  /** First in the meeting (Zoom join or door check-in). */
  attended_at: string | null
  cancelled_at: string | null
  created_at: string
  sharer_name: string | null
  /** 2607-DEV-593: the guest asked their sharer about joining. */
  join_interest_at: string | null
}

export type CallerRegistration = {
  id: string
  status: string
}

export type EventDetail = {
  id: string
  title: string
  description: string | null
  meeting_url: string | null
  /** Address or venue (2611-DEV-853). */
  location: string | null
  allow_guest_registration: boolean
  available_roles: string[]
  start_time: string
  end_time: string
  is_all_day: boolean
  category: 'N21' | 'Personal'
  event_type: 'in-person' | 'online' | 'hybrid' | null
  week_number: number
  role_slots: RoleSlot[]
  caller_registration: CallerRegistration | null
  /** Reached through a personal ticket, not the Attend button. */
  ticketed: boolean
  /** The viewer's ticket state on a ticketed event (2611-DEV-855); null otherwise. */
  ticket: ViewerTicket | null
  /** Set when the event was cancelled (2611-DEV-825, #821). */
  cancelled_at: string | null
}
