import { z } from 'zod'
import { adminAction, admitWaitlisted } from '@/lib/server/tickets/admin'

/** 2612-DEV-926: "Let in" — admits someone waiting for a place on a full event. */
export const POST = adminAction(z.object({}), (deps, id) => admitWaitlisted(deps, id))
