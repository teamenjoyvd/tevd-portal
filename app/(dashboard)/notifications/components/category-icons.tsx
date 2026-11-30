import { CalendarDays, ClipboardCheck, CreditCard, Network, Plane, Ticket, UserRound, type LucideIcon } from 'lucide-react'
import type { CategoryId } from '@/lib/notifications/registry'

export const CATEGORY_ICONS: Record<CategoryId, LucideIcon> = {
  trips: Plane,
  events: CalendarDays,
  requests: ClipboardCheck,
  tickets: Ticket,
  account: UserRound,
  network: Network,
  payments: CreditCard,
}
