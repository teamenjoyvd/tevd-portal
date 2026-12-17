// Single source of truth for all navigation configs.
// Adding, removing, or renaming a route = one edit here, propagates everywhere.
//
// Consumer guide:
//   Header    — PUBLIC_NAV + FOOTER_MEMBER_NAV (library + roles, no /los)
//   Footer    — PUBLIC_NAV + FOOTER_MEMBER_NAV (library + roles, no /los)
//   AdminNav  — ADMIN_SECTIONS + ADMIN_SETTINGS (ADMIN_NAV is the flat list of every page)

export type NavItem = {
  href: string
  labels: { en: string; bg: string }
  minRole?: 'guest' | 'member' | 'core' | 'admin'
}

// Role hierarchy — higher rank = more access.
// Signed-out users receive rank -1 (filtered from all member items).
const ROLE_RANK: Record<'guest' | NonNullable<NavItem['minRole']>, number> = {
  guest:  0,
  member: 1,
  core:   2,
  admin:  3,
}

/**
 * Returns only the nav items the given role is permitted to see.
 * Items without minRole are always included.
 * Pass `role = undefined` for signed-out users — they see PUBLIC_NAV only.
 */
export function filterNav(items: NavItem[], role: string | undefined): NavItem[] {
  const rank = role !== undefined ? (ROLE_RANK[role as keyof typeof ROLE_RANK] ?? -1) : -1
  return items.filter(item => !item.minRole || rank >= ROLE_RANK[item.minRole])
}

export const PUBLIC_NAV: NavItem[] = [
  { href: '/',         labels: { en: 'Home',     bg: 'Начало'    } },
  { href: '/about',    labels: { en: 'About',    bg: 'За нас'    } },
  { href: '/calendar', labels: { en: 'Calendar', bg: 'Календар'  } },
  { href: '/trips',    labels: { en: 'Trips',    bg: 'Пътувания' } },
]

export const MEMBER_NAV: NavItem[] = [
  { href: '/library', labels: { en: 'Library',    bg: 'Библиотека'  }, minRole: 'member' },
  { href: '/los',     labels: { en: 'My Network', bg: 'Моята мрежа' }, minRole: 'member' },
  { href: '/roles',   labels: { en: 'Roles',      bg: 'Роли'        }, minRole: 'core'   },
]

// Footer and Header both show library + roles but not /los
export const FOOTER_MEMBER_NAV: NavItem[] = MEMBER_NAV.filter(
  item => item.href !== '/los'
)

/**
 * The admin menu (2612-DEV-1074). Sections are nouns: what a page is about.
 * Things to act on ("approve", "check") live in Home's to-do list, not here,
 * and setup (Settings) sits apart. Each page belongs to exactly one section;
 * a section with one page shows no sub-menu. Addresses never change here:
 * only where a page sits in the menu.
 */
export type AdminSection = {
  key: 'home' | 'events' | 'trips' | 'people' | 'money' | 'website'
  /** Where the section opens: its first page. */
  href: string
  labels: { en: string; bg: string }
  /** The section's own sub-menu. Empty for Home. */
  pages: NavItem[]
}

export const ADMIN_HOME = '/admin'

export const ADMIN_SECTIONS: AdminSection[] = [
  { key: 'home', href: ADMIN_HOME, labels: { en: 'Home', bg: 'Начало' }, pages: [] },
  {
    key: 'events', href: '/admin/calendar', labels: { en: 'Events', bg: 'Събития' },
    pages: [
      { href: '/admin/calendar', labels: { en: 'Calendar',         bg: 'Календар'           } },
      { href: '/admin/tickets',  labels: { en: 'Tickets',          bg: 'Билети'             } },
      { href: '/admin/door',     labels: { en: 'Door',             bg: 'Вход'               } },
      { href: '/admin/bp',       labels: { en: 'Business Preview', bg: 'Бизнес презентация' } },
      { href: '/admin/stats',    labels: { en: 'Statistics',       bg: 'Статистика'         } },
    ],
  },
  {
    key: 'trips', href: '/admin/trips', labels: { en: 'Trips', bg: 'Пътувания' },
    pages: [{ href: '/admin/trips', labels: { en: 'Trips', bg: 'Пътувания' } }],
  },
  {
    key: 'people', href: '/admin/members', labels: { en: 'People', bg: 'Хора' },
    pages: [
      { href: '/admin/members',      labels: { en: 'Members',  bg: 'Членове' } },
      { href: '/admin/approval-hub', labels: { en: 'Requests', bg: 'Заявки'  } },
    ],
  },
  {
    key: 'money', href: '/admin/payments', labels: { en: 'Money', bg: 'Финанси' },
    pages: [
      { href: '/admin/payments', labels: { en: 'Payments', bg: 'Плащания' } },
      { href: '/admin/items',    labels: { en: 'Fees',     bg: 'Такси'    } },
    ],
  },
  {
    key: 'website', href: '/admin/content', labels: { en: 'Website', bg: 'Сайт' },
    pages: [{ href: '/admin/content', labels: { en: 'Website', bg: 'Сайт' } }],
  },
]

export const ADMIN_SETTINGS: NavItem = { href: '/admin/settings', labels: { en: 'Settings', bg: 'Настройки' } }

/** Every admin page the menu reaches, Home first: what the 390px e2e sweep walks. */
export const ADMIN_NAV: NavItem[] = [
  { href: ADMIN_HOME, labels: ADMIN_SECTIONS[0].labels },
  ...ADMIN_SECTIONS.flatMap(s => s.pages),
  ADMIN_SETTINGS,
]

/** True when `pathname` is `href` or a page below it (`/admin/trips/123`). */
export function isUnder(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}

/** The section a page belongs to; null for Settings and anything unknown. */
export function adminSectionFor(pathname: string): AdminSection | null {
  if (pathname === ADMIN_HOME) return ADMIN_SECTIONS[0]
  return ADMIN_SECTIONS.find(s => s.pages.some(p => isUnder(pathname, p.href))) ?? null
}
