import { clerkClient } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'

/** The two columns every caller selects to address a member. */
export type ProfileEmailFields = {
  contact_email: string | null
  clerk_id: string | null
}

/**
 * The address to email a member at, or null when there is none (2612-DEV-1004).
 *
 * `contact_email` is the member's stated preference and wins outright. It is
 * nullable and unset for a sizeable share of real profiles (12 of 68 active
 * share links on 2026-08-09), which used to mean silent non-delivery — hence
 * the fallback to the Clerk primary address, which every authenticating member
 * has and which Clerk has verified. Profiles with no `clerk_id` (admin-created
 * spouse/co-owner rows) still resolve to null: there is no address to reach
 * them at. First written for share notifications (2608-DEV-704).
 */
export async function resolveProfileEmail(profile: ProfileEmailFields | null | undefined): Promise<string | null> {
  if (profile == null) return null
  // A blank contact_email is not an address, but it must not shadow the Clerk
  // fallback either.
  const preferred = profile.contact_email?.trim()
  if (preferred != null && preferred !== '') return preferred

  const clerkId = profile.clerk_id?.trim()
  if (clerkId == null || clerkId === '') return null

  try {
    const clerk = await clerkClient()
    const user = await clerk.users.getUser(clerkId)
    return user.primaryEmailAddress?.emailAddress ?? null
  } catch (err) {
    // A Clerk outage must not throw inside an email path — callers treat null
    // as "nothing to send", which is the correct degradation.
    console.error('[resolveProfileEmail] Clerk lookup failed:', err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * The same, from a profile id: for callers whose row came from an RPC or join
 * that does not carry `clerk_id`. Null when the profile is missing.
 */
export async function resolveProfileEmailById(profileId: string): Promise<string | null> {
  const { data, error } = await createServiceClient()
    .from('profiles')
    .select('contact_email, clerk_id')
    .eq('id', profileId)
    .maybeSingle()
  if (error) {
    console.error('[resolveProfileEmailById] profile lookup failed:', error.message)
    return null
  }
  return resolveProfileEmail(data)
}
