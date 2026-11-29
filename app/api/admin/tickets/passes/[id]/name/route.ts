import { z } from 'zod'
import { adminAction, renamePass } from '@/lib/server/tickets/admin'

export const POST = adminAction(z.object({ name: z.string().trim().min(2).max(200) }), (deps, id, { name }) => renamePass(deps, id, name))
