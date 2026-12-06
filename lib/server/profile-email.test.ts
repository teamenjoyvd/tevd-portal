import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getUser: vi.fn(), row: null as unknown, error: null as unknown }))

vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({ users: { getUser: (id: string) => h.getUser(id) } }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: h.row, error: h.error }) }
    return { from: () => chain }
  },
}))

const { resolveProfileEmail, resolveProfileEmailById } = await import('./profile-email')

beforeEach(() => {
  h.getUser.mockReset().mockResolvedValue({ primaryEmailAddress: { emailAddress: 'clerk@example.com' } })
  h.row = null
  h.error = null
})

describe('resolveProfileEmail (2612-DEV-1004)', () => {
  it('prefers contact_email, trimmed, without asking Clerk', async () => {
    expect(await resolveProfileEmail({ contact_email: ' me@example.com ', clerk_id: 'user_1' })).toBe('me@example.com')
    expect(h.getUser).not.toHaveBeenCalled()
  })

  it.each([null, '', '   '])('falls back to the Clerk primary address when contact_email is %j', async (contact_email) => {
    expect(await resolveProfileEmail({ contact_email, clerk_id: 'user_1' })).toBe('clerk@example.com')
    expect(h.getUser).toHaveBeenCalledWith('user_1')
  })

  it('is null with no contact_email and no clerk_id', async () => {
    expect(await resolveProfileEmail({ contact_email: null, clerk_id: null })).toBeNull()
    expect(await resolveProfileEmail(null)).toBeNull()
  })

  it('is null, not a throw, when Clerk fails or has no primary address', async () => {
    h.getUser.mockRejectedValueOnce(new Error('clerk down'))
    expect(await resolveProfileEmail({ contact_email: null, clerk_id: 'user_1' })).toBeNull()
    h.getUser.mockResolvedValueOnce({ primaryEmailAddress: null })
    expect(await resolveProfileEmail({ contact_email: null, clerk_id: 'user_1' })).toBeNull()
  })
})

describe('resolveProfileEmailById', () => {
  it('reads the profile row, then resolves it', async () => {
    h.row = { contact_email: null, clerk_id: 'user_2' }
    expect(await resolveProfileEmailById('p1')).toBe('clerk@example.com')
  })

  it('is null for a missing profile or a read error', async () => {
    expect(await resolveProfileEmailById('p1')).toBeNull()
    h.error = { message: 'boom' }
    expect(await resolveProfileEmailById('p1')).toBeNull()
  })
})
