import type { ZoomWebinarOption } from '@/app/api/admin/zoom/series/route'

/**
 * The one unlinked upcoming webinar that starts at the same instant as the
 * event, or null when none or several do: never guess (ADR-022 step 1d).
 */
export function suggestWebinar(webinars: readonly ZoomWebinarOption[], eventStart: string | null | undefined): ZoomWebinarOption | null {
  if (!eventStart) return null
  const at = Date.parse(eventStart)
  if (Number.isNaN(at)) return null
  const same = webinars.filter((w) => w.linked === null && w.start_time !== null && Date.parse(w.start_time) === at)
  return same.length === 1 ? same[0] : null
}
