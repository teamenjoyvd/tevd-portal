// 2612-DEV-928: who a reminder goes to.
//
// Both schedulers (guest registrations, 20260705000800; ticket admissions,
// 2611-DEV-907) write the recipient into the queue row's payload as
// { email, name }, and delivery sends to that address. Reading it from the
// payload shows the person the email really goes to, whichever table the
// place lives in, so the admin lists need no join to either.

export type ReminderRecipient = { name: string | null; email: string | null }

/** The queue columns an admin reminder list needs. */
export const REMINDER_COLUMNS = 'id, type, send_at, sent_at, status, payload'

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)

export function reminderRecipient(payload: unknown): ReminderRecipient {
  const p = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {}
  return { name: text(p.name), email: text(p.email) }
}

/** Swaps a row's payload for its recipient, so nothing else in it reaches the client. */
export function withRecipient<T extends { payload: unknown }>(row: T): Omit<T, 'payload'> & { recipient: ReminderRecipient } {
  const { payload, ...rest } = row
  return { ...rest, recipient: reminderRecipient(payload) }
}
