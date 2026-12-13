import { randomBytes } from 'crypto'
import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export const BP_CODE = /^[a-z0-9]{8}$/

/** Eight characters from an alphabet with no look-alikes (0/o, 1/l/i). */
export function newBpCode(bytes = randomBytes(8)): string {
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')
}

/** ADR-024: each member has one permanent personal link, /bp?s=<code>. */
export async function memberBpCode(supabase: ServiceClient, profileId: string): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase.from('member_bp_links').select('code').eq('profile_id', profileId).maybeSingle()
    if (error) throw error
    if (data !== null) return data.code
    const { error: insertError } = await supabase.from('member_bp_links').insert({ profile_id: profileId, code: newBpCode() })
    // 23505: this member got one meanwhile, or the code was taken; read again.
    if (insertError && insertError.code !== '23505') throw insertError
  }
  throw new Error('no personal /bp code')
}

export type ClaimedLead = { leadId: string | null; ownerId: string | null; member: boolean; fresh: boolean }

/** First member wins, decided in SQL (bp_claim_lead). A member registering is not a lead. */
export async function claimLead(
  supabase: ServiceClient,
  p: { email: string; name: string; code: string | null; ip: string; userAgent: string; profileId: string | null },
): Promise<ClaimedLead> {
  const { data, error } = await supabase.rpc('bp_claim_lead', {
    p_email: p.email,
    p_name: p.name,
    p_code: p.code !== null && BP_CODE.test(p.code) ? p.code : null,
    p_ip: p.ip,
    p_user_agent: p.userAgent,
    p_profile_id: p.profileId,
  })
  if (error) throw error
  const r = data as { lead_id: string | null; owner_profile_id: string | null; member: boolean; new?: boolean }
  return { leadId: r.lead_id, ownerId: r.owner_profile_id, member: r.member, fresh: r.new === true }
}

/**
 * The owner's invite link for this one Monday, made if missing, so the existing
 * registered and attended emails and My invites see the guest (ADR-024). An
 * active link the member already shared for that event is reused as it is.
 */
export async function ownerShareToken(supabase: ServiceClient, ownerId: string, eventId: string): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await supabase
      .from('event_share_links')
      .select('token')
      .eq('profile_id', ownerId)
      .eq('event_id', eventId)
      .is('revoked_at', null)
      .maybeSingle()
    if (error) throw error
    if (data !== null) return data.token
    const { error: insertError } = await supabase
      .from('event_share_links')
      .insert({ profile_id: ownerId, event_id: eventId, token: randomBytes(16).toString('base64url'), share_method: 'bp' })
    if (insertError && insertError.code !== '23505') throw insertError
  }
  throw new Error('no owner share link')
}
