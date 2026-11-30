import { z } from 'zod'
import { adminAction, correctAdmissionEmail } from '@/lib/server/tickets/admin'

/** 2611-DEV-903: move an online place to a corrected address, in Zoom too. */
export const POST = adminAction(z.object({ email: z.email().max(320) }), (deps, id, { email }) => correctAdmissionEmail(deps, id, email.trim().toLowerCase()))
