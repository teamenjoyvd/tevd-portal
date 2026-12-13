import { z } from 'zod'
import { adminAction } from '@/lib/server/tickets/admin'

/** ADR-024: only an admin changes a lead's owner; bp_reassign_lead_owner audits it. */
export const POST = adminAction(
  z.object({ owner_id: z.uuid().nullable(), note: z.string().trim().max(500).optional() }),
  async (deps, id, { owner_id, note }) => {
    const { error } = await deps.supabase.rpc('bp_reassign_lead_owner', {
      p_lead: id, p_owner: owner_id, p_actor: deps.adminId, p_note: note ?? null,
    })
    if (error) throw error
    return { ok: true }
  },
)
