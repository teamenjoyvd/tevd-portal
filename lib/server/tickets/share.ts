import type { createServiceClient } from '@/lib/supabase/service'

type Supabase = ReturnType<typeof createServiceClient>

/** Share tokens are opaque; anything outside this shape credits nobody. */
const TOKEN = /^[A-Za-z0-9_-]{8,128}$/

/**
 * The share link a `?share=` token names for this event (ADR-022). A revoked
 * link, a link for another event or a malformed token credits nobody: the
 * person still registers, uncredited.
 */
export async function resolveShareLink(supabase: Supabase, eventId: string, token: string | null | undefined): Promise<string | null> {
  if (typeof token !== 'string' || !TOKEN.test(token)) return null
  const { data, error } = await supabase
    .from('event_share_links')
    .select('id')
    .eq('token', token)
    .eq('event_id', eventId)
    .is('revoked_at', null)
    .maybeSingle()
  if (error) throw error
  return data?.id ?? null
}

/** A safe `?share=` suffix to carry the token to the next page, or ''. */
export function shareQuery(token: string | null | undefined, joiner: '?' | '&' = '?'): string {
  return typeof token === 'string' && TOKEN.test(token) ? `${joiner}share=${encodeURIComponent(token)}` : ''
}
