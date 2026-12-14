import { z } from 'zod'

/**
 * The only code that talks to Zoom (ADR-017). Server-only.
 *
 * Errors never carry response bodies or URLs: both can hold attendee details.
 */
export class ZoomError extends Error {
  constructor(
    public kind: 'retryable' | 'permanent',
    public status: number,
    public zoomCode?: number,
  ) {
    super(`Zoom ${kind} error ${status}${zoomCode === undefined ? '' : ` (${zoomCode})`}`)
    this.name = `ZoomError_${kind}_${status}`
  }
}

export function isZoomConfigured(): boolean {
  return Boolean(process.env.ZOOM_ACCOUNT_ID && process.env.ZOOM_CLIENT_ID && process.env.ZOOM_CLIENT_SECRET)
}

/** There is one Zoom account, so outside production only listed webinars may be touched. */
export function isEventAllowed(eventRef: string): boolean {
  if (process.env.VERCEL_ENV === 'production') return true
  const allowed = (process.env.ZOOM_ALLOWED_EVENT_IDS ?? '').split(',').map((id) => id.replace(/\s/g, ''))
  return allowed.includes(eventRef)
}

export function assertEventAllowed(eventRef: string): void {
  if (!/^\d{9,12}$/.test(eventRef)) throw new ZoomError('permanent', 400)
  if (!isEventAllowed(eventRef)) throw new ZoomError('permanent', 403)
}

/**
 * 2611-DEV-859: a one-off webinar (type 5) has one session, stored with the
 * webinar's own id as its session ref. Zoom takes no occurrence id for it.
 */
function occurrence(name: 'occurrence_id' | 'occurrence_ids', eventRef: string, sessionRef: string): string {
  return sessionRef === eventRef ? '' : `?${new URLSearchParams({ [name]: sessionRef })}`
}

const TIMEOUT_MS = 15_000
const EARLY_MS = 60_000
let cached: { token: string; expiresAt: number } | null = null

export function resetTokenCache(): void {
  cached = null
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new ZoomError('retryable', 0)
  }
}

const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number() })

async function getToken(): Promise<string> {
  if (cached !== null && cached.expiresAt - Date.now() > EARLY_MS) return cached.token
  if (!isZoomConfigured()) throw new ZoomError('permanent', 0)
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = process.env
  const res = await send(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(ZOOM_ACCOUNT_ID ?? '')}`,
    {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString('base64')}` },
    },
  )
  if (!res.ok) throw new ZoomError(res.status >= 500 || res.status === 429 ? 'retryable' : 'permanent', res.status)
  const parsed = tokenSchema.safeParse(await res.json().catch(() => null))
  if (!parsed.success) throw new ZoomError('permanent', res.status)
  cached = { token: parsed.data.access_token, expiresAt: Date.now() + parsed.data.expires_in * 1000 }
  return cached.token
}

const errorSchema = z.object({ code: z.number().optional(), message: z.string().optional() })

async function toError(res: Response): Promise<ZoomError> {
  const body = errorSchema.safeParse(await res.json().catch(() => null))
  const code = body.success ? body.data.code : undefined
  // The daily registrant limit answers 429 until 00:00 UTC: retrying only burns the claim.
  const daily = body.success && /daily|per day|within one day/i.test(body.data.message ?? '')
  const retryable = res.status >= 500 || (res.status === 429 && !daily)
  return new ZoomError(retryable ? 'retryable' : 'permanent', res.status, code)
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const once = async () =>
    send(`https://api.zoom.us/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  let res = await once()
  if (res.status === 401) {
    resetTokenCache()
    res = await once()
  }
  if (!res.ok) throw await toError(res)
  return res
}

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await res.json().catch(() => null))
  if (!parsed.success) throw new ZoomError('permanent', res.status)
  return parsed.data
}

const webinarSchema = z.object({
  topic: z.string(),
  type: z.number(),
  agenda: z.string().optional(),
  // Set on a one-off webinar; a recurring one has its times in `occurrences`.
  start_time: z.string().optional(),
  duration: z.number().optional(),
  settings: z.object({ registration_type: z.number().optional(), approval_type: z.number().optional() }),
  occurrences: z
    .array(z.object({ occurrence_id: z.string(), start_time: z.string(), duration: z.number(), status: z.string() }))
    .default([]),
})
export type ZoomWebinar = z.infer<typeof webinarSchema>

export async function getWebinar(eventRef: string): Promise<ZoomWebinar> {
  assertEventAllowed(eventRef)
  return parse(await call('GET', `/webinars/${eventRef}`), webinarSchema)
}

/**
 * 2612-DEV-976: writes registration settings, nothing else. Only an admin's
 * import calls it (ADR-023: the portal sets the Zoom settings it needs).
 */
export async function updateWebinarSettings(eventRef: string, settings: { registration_type?: 2; approval_type?: 1 }) {
  assertEventAllowed(eventRef)
  await call('PATCH', `/webinars/${eventRef}`, { settings })
}

const countSchema = z.object({ total_records: z.number().default(0) })

/** Approved plus pending registrants, across every session (2612-DEV-976). */
export async function countRegistrants(eventRef: string): Promise<number> {
  assertEventAllowed(eventRef)
  let total = 0
  for (const status of ['approved', 'pending']) {
    const query = new URLSearchParams({ status, page_size: '1' })
    total += (await parse(await call('GET', `/webinars/${eventRef}/registrants?${query}`), countSchema)).total_records
  }
  return total
}

const listSchema = z.object({
  webinars: z
    .array(
      z.object({
        id: z.union([z.number(), z.string()]).transform(String),
        topic: z.string(),
        type: z.number(),
        start_time: z.string().optional(),
      }),
    )
    .default([]),
  next_page_token: z.string().optional(),
})
export type ZoomWebinarListItem = z.infer<typeof listSchema>['webinars'][number]

const MAX_PAGES = 3

/**
 * Upcoming webinars on the account, for picking one to link (2611-DEV-859).
 * Outside production only allow-listed ones are returned.
 */
export async function listUpcomingWebinars(): Promise<ZoomWebinarListItem[]> {
  const found: ZoomWebinarListItem[] = []
  let pageToken = ''
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ type: 'upcoming', page_size: '300' })
    if (pageToken !== '') query.set('next_page_token', pageToken)
    const body = await parse(await call('GET', `/users/me/webinars?${query}`), listSchema)
    found.push(...body.webinars)
    pageToken = body.next_page_token ?? ''
    if (pageToken === '') break
  }
  return found.filter((w) => isEventAllowed(w.id))
}

const registrantSchema = z.object({ registrant_id: z.string().min(1), join_url: z.url() })

/** Same email and session returns the same registration; the name sent last wins. */
export async function createRegistrant(
  eventRef: string,
  sessionRef: string,
  person: { email: string; first_name: string; last_name: string },
) {
  assertEventAllowed(eventRef)
  const query = occurrence('occurrence_ids', eventRef, sessionRef)
  return parse(await call('POST', `/webinars/${eventRef}/registrants${query}`, person), registrantSchema)
}

export async function approveRegistrant(eventRef: string, sessionRef: string, id: string, email: string) {
  assertEventAllowed(eventRef)
  const query = occurrence('occurrence_id', eventRef, sessionRef)
  await call('PUT', `/webinars/${eventRef}/registrants/status${query}`, {
    action: 'approve',
    registrants: [{ id, email }],
  })
}

/** DELETE, never `action: cancel`: a cancelled person cannot be registered again. */
export async function deleteRegistrant(eventRef: string, sessionRef: string, id: string) {
  assertEventAllowed(eventRef)
  const query = occurrence('occurrence_id', eventRef, sessionRef)
  try {
    await call('DELETE', `/webinars/${eventRef}/registrants/${encodeURIComponent(id)}${query}`)
  } catch (err) {
    // Already gone is what the caller wanted. Zoom says so with 400 / 3000, not 404.
    const gone = err instanceof ZoomError && (err.status === 404 || (err.status === 400 && err.zoomCode === 3000))
    if (!gone) throw err
  }
}

// ── After a session (ADR-022 step 1b) ───────────────────────────────────────

/** Zoom wants a UUID that starts with "/" or holds "//" encoded twice. */
function uuidPath(uuid: string): string {
  const once = encodeURIComponent(uuid)
  return uuid.startsWith('/') || uuid.includes('//') ? encodeURIComponent(once) : once
}

const instancesSchema = z.object({
  webinars: z.array(z.object({ uuid: z.string().min(1), start_time: z.string() })).default([]),
})
export type ZoomPastInstance = z.infer<typeof instancesSchema>['webinars'][number]

/** The webinar's sessions that have taken place, each with its own UUID. */
export async function listPastInstances(eventRef: string): Promise<ZoomPastInstance[]> {
  assertEventAllowed(eventRef)
  return (await parse(await call('GET', `/past_webinars/${eventRef}/instances`), instancesSchema)).webinars
}

const reportSchema = z.object({
  participants: z
    .array(
      z.object({
        registrant_id: z.string().optional(),
        user_email: z.string().optional(),
        // The display name; kept for rows no admission matches (2612-DEV-936).
        name: z.string().optional(),
        // Seconds in this one join; a person who rejoins has several rows.
        duration: z.number().nonnegative().default(0),
      }),
    )
    .default([]),
  next_page_token: z.string().optional(),
})
export type ZoomReportRow = z.infer<typeof reportSchema>['participants'][number]

const MAX_REPORT_PAGES = 20

/**
 * Zoom's participants report for one past session: one row per join. Needs the
 * report scope (report:read:list_webinar_participants:admin); without it Zoom
 * answers with a permanent error, which the caller treats as "no report".
 */
export async function listParticipantReport(eventRef: string, instanceUuid: string): Promise<ZoomReportRow[]> {
  assertEventAllowed(eventRef)
  const rows: ZoomReportRow[] = []
  let pageToken = ''
  for (let page = 0; page < MAX_REPORT_PAGES; page++) {
    // Zoom leaves registrant_id out unless asked (2612-DEV-1047); without it only the email matched.
    const query = new URLSearchParams({ page_size: '300', include_fields: 'registrant_id' })
    if (pageToken !== '') query.set('next_page_token', pageToken)
    const body = await parse(await call('GET', `/report/webinars/${uuidPath(instanceUuid)}/participants?${query}`), reportSchema)
    rows.push(...body.participants)
    pageToken = body.next_page_token ?? ''
    if (pageToken === '') break
  }
  return rows
}
