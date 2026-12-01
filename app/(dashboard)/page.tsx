import { createServiceClient } from '@/lib/supabase/service'
import { showCancelledEvents } from '@/lib/server/site-settings'
import { auth } from '@clerk/nextjs/server'
import BentoGrid from '@/components/bento/BentoGrid'
import BentoCard from '@/components/bento/BentoCard'
import ProfileTile from '@/app/(dashboard)/components/tiles/ProfileTile'
import LinksGuidesTile from '@/app/(dashboard)/components/tiles/LinksGuidesTile'
import LocationTile from '@/app/(dashboard)/components/tiles/LocationTile'
import ThemeTile from '@/app/(dashboard)/components/tiles/ThemeTile'
import FontSizeTile from '@/app/(dashboard)/components/tiles/FontSizeTile'
import SocialsTile from '@/app/(dashboard)/components/tiles/SocialsTile'
import CalendarTile from '@/app/(dashboard)/components/tiles/CalendarTile'
import HeroTile from '@/app/(dashboard)/components/tiles/HeroTile'
import AboutTile from '@/app/(dashboard)/components/tiles/AboutTile'
import AnnouncementTile from '@/app/(dashboard)/components/tiles/AnnouncementTile'
import TripHeroTile from '@/app/(dashboard)/components/tiles/TripHeroTile'
import VerifyNudgeDialog from '@/app/(dashboard)/components/VerifyNudgeDialog'
import InstallHint from '@/app/(dashboard)/components/InstallHint'
import { todayInSofia } from '@/lib/format'

export const dynamic = 'force-dynamic'

type Announcement = {
  id: string; titles: Record<string, string>; contents: Record<string, string>
  is_active: boolean; slug: string | null
}
type SiteLink = { id: string; label: { en: string; bg: string }; url: string }
type Guide = { id: string; slug: string; title: { en: string; bg: string }; emoji: string | null }
type Trip = { id: string; title: string; destination: string; start_date: string; end_date: string; image_url: string | null }
type CalendarEvent = { id: string; title: string; start_time: string; end_time: string | null; event_type: string | null; is_all_day: boolean; cancelled_at: string | null }

export default async function HomePage() {
  let userId: string | null = null
  try { const session = await auth(); userId = session.userId } catch { userId = null }

  const supabase = createServiceClient()
  let role = 'guest'
  if (userId) {
    const { data: profile } = await supabase.from('profiles').select('role').eq('clerk_id', userId).single()
    if (profile?.role) role = profile.role
  }

  // All-day events are stored as Sofia midnight in UTC (22:00 UTC the prior day for EET,
  // 21:00 UTC for EEST). To avoid filtering them out the moment Sofia midnight passes,
  // subtract 3h from UTC midnight — covers both EET (+02:00) and EEST (+03:00) offsets.
  const calendarFrom = new Date(new Date().setUTCHours(0, 0, 0, 0) - 3 * 3600 * 1000).toISOString()
  // 2612-DEV-968: same rule as listEventsForRole.
  const hideCancelled = role !== 'admin' && !(await showCancelledEvents(supabase))

  // Hero "Next Trip": only trips still sign-up-able (not yet ended). `end_date` is a
  // DATE column → compare as YYYY-MM-DD in Europe/Sofia local time (UTC would still
  // show yesterday just after Sofia midnight).
  const todayDate = todayInSofia()

  const [announcementsRes, linksRes, tripsRes, guidesRes, eventsRes] = await Promise.all([
    supabase.from('announcements').select('id, titles, contents, is_active, slug').eq('is_active', true)
      .contains('access_roles', [role]).order('created_at', { ascending: false }).limit(5),
    supabase.from('links').select('id, label, url').eq('is_active', true).contains('access_roles', [role]).order('sort_order').limit(6),
    supabase.from('trips').select('id, title, destination, start_date, end_date, image_url')
      .contains('access_roles', [role]).gte('end_date', todayDate).order('start_date').limit(3),
    supabase.from('guides').select('id, slug, title, emoji')
      .eq('is_published', true).contains('access_roles', [role])
      .order('created_at', { ascending: false }).limit(6),
    supabase.from('calendar_events')
      .select('id, title, start_time, end_time, event_type, is_all_day, cancelled_at')
      .contains('access_roles', [role])
      .gte('start_time', calendarFrom)
      // Same rule as listEventsForRole (2611-DEV-825, 2612-DEV-968).
      .or(hideCancelled ? 'cancelled_at.is.null' : `cancelled_at.is.null,end_time.gte.${new Date().toISOString()}`)
      .order('start_time')
      .limit(5),
  ])

  const announcements  = (announcementsRes.data ?? []) as unknown as Announcement[]
  const links          = (linksRes.data ?? []) as unknown as SiteLink[]
  const trips          = (tripsRes.data ?? []) as unknown as Trip[]
  const guides         = (guidesRes.data ?? []) as unknown as Guide[]
  const events         = (eventsRes.data ?? []) as unknown as CalendarEvent[]

  const featuredAnnouncement = announcements[0] ?? null
  const announcementSlug     = featuredAnnouncement?.slug ?? null
  const nextTrip = trips[0] ?? null

  return (
    <div style={{ backgroundColor: 'var(--bg-global)' }}>

      {/* ── DESKTOP (md+) ──────────────────────────────────────────────────────── */}
      <div className="hidden md:block">
        <BentoGrid
          className="py-4 pb-16"
          style={{ gridTemplateRows: 'repeat(4, minmax(220px, auto))' }}
        >

          <BentoCard
            variant="forest"
            colSpan={6}
            rowSpan={2}
            className="bento-tile relative overflow-hidden"
            style={{ gridColumn: '1 / span 6', gridRow: '1 / span 2', animationDelay: '0ms' }}
          >
            <HeroTile />
          </BentoCard>

          <BentoCard
            variant="default"
            colSpan={3}
            rowSpan={1}
            className="bento-tile flex flex-col"
            style={{ gridColumn: '7 / span 3', gridRow: '1 / span 1', animationDelay: '100ms' }}
          >
            <AboutTile />
          </BentoCard>

          <CalendarTile
            events={events}
            colSpan={3}
            rowSpan={2}
            style={{ gridColumn: '10 / span 3', gridRow: '1 / span 2' }}
          />

          <LinksGuidesTile
            links={links}
            guides={guides}
            colSpan={3}
            rowSpan={2}
            style={{ gridColumn: '7 / span 3', gridRow: '2 / span 2' }}
          />

          {featuredAnnouncement && Object.keys(featuredAnnouncement.titles).length > 0 && (
            <BentoCard
              variant="default"
              colSpan={3}
              rowSpan={1}
              className="bento-tile flex flex-col"
              style={{ gridColumn: '1 / span 3', gridRow: '3 / span 1', animationDelay: '250ms' }}
            >
              <AnnouncementTile
                titles={featuredAnnouncement.titles}
                contents={featuredAnnouncement.contents}
                slug={announcementSlug}
              />
            </BentoCard>
          )}

          <LocationTile
            colSpan={3}
            rowSpan={1}
            style={{ gridColumn: '4 / span 3', gridRow: '3 / span 1' }}
          />

          <ProfileTile
            colSpan={3}
            rowSpan={1}
            style={{ gridColumn: '10 / span 3', gridRow: '3 / span 1' }}
          />

          {nextTrip && (
            <BentoCard
              variant="crimson"
              colSpan={3}
              rowSpan={1}
              className="bento-tile relative overflow-hidden p-0"
              style={{ gridColumn: '1 / span 3', gridRow: '4 / span 1', animationDelay: '200ms' }}
            >
              <TripHeroTile trip={nextTrip} />
            </BentoCard>
          )}

          <SocialsTile
            colSpan={3}
            rowSpan={1}
            style={{ gridColumn: '4 / span 3', gridRow: '4 / span 1' }}
          />

          <FontSizeTile
            colSpan={3}
            rowSpan={1}
            style={{ gridColumn: '7 / span 3', gridRow: '4 / span 1' }}
          />

          <ThemeTile
            colSpan={3}
            rowSpan={1}
            style={{ gridColumn: '10 / span 3', gridRow: '4 / span 1' }}
          />

        </BentoGrid>
      </div>

      {/* ── MOBILE (< md) ──────────────────────────────────────────────────────── */}
      <div className="md:hidden flex flex-col gap-3 px-4 py-4 pb-24">

        <BentoCard variant="forest" className="relative overflow-hidden" style={{ minHeight: 200 }}>
          <HeroTile />
        </BentoCard>

        <ProfileTile style={{ minHeight: 200 }} />

        <CalendarTile events={events} style={{ minHeight: 200 }} />

        {nextTrip && (
          <BentoCard variant="crimson" className="relative overflow-hidden p-0" style={{ minHeight: 200 }}>
            <TripHeroTile trip={nextTrip} />
          </BentoCard>
        )}

        {featuredAnnouncement && Object.keys(featuredAnnouncement.titles).length > 0 && (
          <BentoCard variant="default" className="flex flex-col" style={{ minHeight: 200 }}>
            <AnnouncementTile
              titles={featuredAnnouncement.titles}
              contents={featuredAnnouncement.contents}
              slug={announcementSlug}
            />
          </BentoCard>
        )}

        <LinksGuidesTile links={links} guides={guides} style={{ minHeight: 200 }} />

        <BentoCard variant="default" className="flex flex-col" style={{ minHeight: 200 }}>
          <AboutTile />
        </BentoCard>

        <LocationTile style={{ minHeight: 200 }} />

        <div className="grid grid-cols-2 gap-3" style={{ minHeight: 200 }}>
          <ThemeTile />
          <FontSizeTile />
        </div>

        <SocialsTile style={{ minHeight: 200 }} />

      </div>

      {/* Homepage-only verification nudge. Mounted once outside both layout
          branches — it is a portalled dialog, so it renders nothing inline and
          decides for itself whether the signed-in user is in a state worth
          interrupting (2608-DEV-742). */}
      <VerifyNudgeDialog />
      {userId && role !== 'guest' && <InstallHint />}

    </div>
  )
}
