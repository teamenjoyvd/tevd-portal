export type SlotLabel = 'HOST' | 'SPEAKER' | 'PRODUCTS'

export const SLOT_LABELS: readonly SlotLabel[] = ['HOST', 'SPEAKER', 'PRODUCTS']

/** Another member's pending request for a slot (2611-DEV-875). */
export type RoleRequester = {
  profileId: string
  name: string
  /** When they asked: `updated_at`, because a renewed request keeps its old `created_at`. */
  at: string
}

/** One role slot as the /roles board shows it (2611-DEV-843). */
export type RoleSlot = {
  label: SlotLabel
  /** The approved holder, if any. */
  holder: { profileId: string; name: string } | null
  /** Other members' pending requests for it, oldest first. Never the viewer's own. */
  requests: RoleRequester[]
}

export type RoleEvent = {
  id: string
  title: string
  start_time: string
  end_time: string
  location: string | null
  /** Only the slots this event has (`event_role_slots`), in SLOT_LABELS order. */
  slots: RoleSlot[]
  /**
   * The viewer's own active (pending or approved) request on this event. One
   * per member per event (UNIQUE event_id, profile_id), so at most one.
   */
  myRequest: { label: string; status: 'pending' | 'approved' } | null
}
