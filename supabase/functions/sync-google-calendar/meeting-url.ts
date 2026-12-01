/**
 * [2608-DEV-765] Which URL in a Google Calendar event is its meeting link.
 *
 * Import-free and Deno-global-free, so vitest can load it (see reconcile.ts).
 *
 * The description fallback used to take the first href of any kind, so a
 * ticket-sales, sponsor or venue link pasted above a hand-typed Zoom link
 * became the event's meeting URL. Now:
 *   1. conferenceData.entryPoints wins, as before.
 *   2. epaygo.bg links are never a meeting link.
 *   3. The first href on a known meeting host wins, wherever it sits.
 *   4. Otherwise a single remaining href is used, as before; several unknown
 *      ones are ambiguous and yield null rather than a guess.
 */

const MEETING_HOSTS = [
  'zoom.us',
  'zoomgov.com',
  'meet.google.com',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
  'whereby.com',
  'meet.jit.si',
]

const NEVER_MEETING_HOSTS = ['epaygo.bg']

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

function onHost(url: string, domains: string[]): boolean {
  const host = hostOf(url)
  return host !== null && domains.some((d) => host === d || host.endsWith(`.${d}`))
}

/** Every href in the description HTML, in document order. */
function descriptionHrefs(rawDesc: string): string[] {
  return [...rawDesc.matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1])
}

/**
 * Priority: conferenceData.entryPoints (video type) > description href (see above).
 * conferenceDataVersion=1 must be set on the API request for conferenceData to be present.
 */
export function extractMeetingUrl(
  item: Record<string, unknown>,
  rawDesc: string | null,
): string | null {
  const conferenceData = item.conferenceData as Record<string, unknown> | undefined
  if (conferenceData) {
    const entryPoints = conferenceData.entryPoints as Array<Record<string, unknown>> | undefined
    if (Array.isArray(entryPoints)) {
      const video = entryPoints.find((e) => e.entryPointType === 'video')
      const uri = video?.uri ?? entryPoints[0]?.uri
      if (typeof uri === 'string') return uri
    }
  }
  if (!rawDesc) return null

  const candidates = descriptionHrefs(rawDesc).filter((href) => !onHost(href, NEVER_MEETING_HOSTS))
  const known = candidates.find((href) => onHost(href, MEETING_HOSTS))
  if (known) return known
  return candidates.length === 1 ? candidates[0] : null
}

/**
 * [2612-DEV-974] Zoom's calendar integration writes the host start link
 * (`https://<host>/s/<webinar id>?pwd=…`) into the Google entry. It opens a
 * "sign in to start" page meant for hosts, so it is never stored: it becomes
 * the attendee link `https://<host>/j/<webinar id>`, without the passcode.
 * The webinar id stays in the text, so imported Zoom sessions still match.
 */
const HOST_START_LINK = /https?:\/\/((?:[a-z0-9-]+\.)*(?:zoom\.us|zoomgov\.com))\/s\/(\d{9,12})[^\s"'<>]*/gi

export function hideHostLinks(text: string): string
export function hideHostLinks(text: string | null): string | null
export function hideHostLinks(text: string | null): string | null {
  if (text === null) return null
  return text.replace(HOST_START_LINK, (_link, host: string, id: string) => `https://${host.toLowerCase()}/j/${id}`)
}

/**
 * [2612-DEV-974] Whether the entry's text names one of the given Zoom webinar
 * ids (Zoom prints them with spaces, so whitespace is removed first). Used to
 * skip a Google copy of a webinar the portal has imported.
 */
export function mentionsWebinar(texts: (string | null)[], webinarIds: readonly string[]): boolean {
  const text = texts.filter((t): t is string => t !== null).join(' ').replace(/\s+/g, '')
  return webinarIds.filter((id) => /^\d+$/.test(id)).some((id) => new RegExp(`(^|\\D)${id}(\\D|$)`).test(text))
}
