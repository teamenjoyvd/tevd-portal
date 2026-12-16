import { Suspense } from 'react'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { withRecipient } from '@/lib/reminders'
import { EmailConfig } from './components/EmailSettingsPanel'
import { EmailTab } from './components/EmailTab'
import { EmailPreviewTab } from './components/EmailPreviewTab'
import { NotificationsTab } from './components/NotificationsTab'
import { RemindersTab, RemindersTabProps } from './components/RemindersTab'
import { SystemTab } from './components/SystemTab'
import { showCancelledEvents } from '@/lib/server/site-settings'
import { SettingsTabs } from './components/SettingsTabs'

const PAGE_SIZE = 50
const REMINDERS_LIMIT = 500
const VALID_TABS = ['email', 'preview', 'notifications', 'reminders', 'system'] as const
type TabValue = typeof VALID_TABS[number]

export default async function AdminSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string; email?: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const sb = createServiceClient()
  const { data: profile } = await sb
    .from('profiles')
    .select('role, contact_email')
    .eq('clerk_id', userId)
    .single()
  if (profile?.role !== 'admin') redirect('/')

  const { tab: rawTab, page: pageParam, email } = await searchParams
  const tab: TabValue = VALID_TABS.includes(rawTab as TabValue) ? (rawTab as TabValue) : 'email'
  const page = Math.max(1, parseInt(pageParam || '1', 10) || 1)

  // Fetch data only for the active tab
  let emailConfig: EmailConfig = { enabled: false, alert_recipient: '', notification_types: {} }
  let notificationsData: { rows: Parameters<typeof NotificationsTab>[0]['rows']; count: number } = { rows: [], count: 0 }
  let remindersData: RemindersTabProps = {
    globalToggles: { reminders_1hr_enabled: true, reminders_15min_enabled: true },
    reminders: [],
    truncated: false,
  }

  if (tab === 'email') {
    const { data } = await sb.from('notification_config').select('value').eq('key', 'email_settings').single()
    emailConfig = (data?.value as unknown as EmailConfig) ?? emailConfig
  }

  if (tab === 'notifications') {
    const from = (page - 1) * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    const { data, count } = await sb
      .from('member_notifications')
      .select('id, created_at, type, title, is_read, deleted_at, profiles!member_notifications_profile_id_fkey(first_name, last_name)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to)
    notificationsData = {
      rows: (data ?? []) as Parameters<typeof NotificationsTab>[0]['rows'],
      count: count ?? 0,
    }
  }

  if (tab === 'reminders') {
    // Read global toggles
    const { data: settingsRows } = await sb
      .from('settings')
      .select('key, value')
      .in('key', ['reminders_1hr_enabled', 'reminders_15min_enabled'])

    const settingsMap = Object.fromEntries((settingsRows ?? []).map(r => [r.key, r.value]))
    const globalToggles = {
      reminders_1hr_enabled: settingsMap['reminders_1hr_enabled'] !== 'false',
      reminders_15min_enabled: settingsMap['reminders_15min_enabled'] !== 'false',
    }

    const { data: reminders, count: remindersCount } = await sb
      .from('notification_queue')
      .select(`
        id, type, send_at, sent_at, status, event_id, payload,
        calendar_events!event_id ( id, title, start_time, reminders_enabled )
      `, { count: 'exact' })
      .in('type', ['event_reminder_1h', 'event_reminder_15m'])
      .order('send_at', { ascending: false })
      .limit(REMINDERS_LIMIT)

    remindersData = {
      globalToggles,
      reminders: (reminders ?? []).map(withRecipient) as RemindersTabProps['reminders'],
      truncated: (remindersCount ?? 0) > REMINDERS_LIMIT,
    }
  }

  return (
    // Not a <main>: app/admin/layout.tsx:20 already provides the page's main
    // landmark, and nesting a second one is invalid HTML. Its max-width,
    // centering and padding came from that shell too, so this element was
    // double-padding the content — 32px of inset per side at 390px.
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>Settings</h1>
        <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>Email, notifications, reminder config, and system settings.</p>
      </div>

      <Suspense>
        <SettingsTabs tab={tab}>
          {tab === 'email' && <EmailTab config={emailConfig} />}
          {tab === 'preview' && <EmailPreviewTab ownEmail={profile.contact_email ?? ''} selected={email} />}
          {tab === 'notifications' && <NotificationsTab rows={notificationsData.rows} page={page} count={notificationsData.count} />}
          {tab === 'reminders' && <RemindersTab {...remindersData} />}
          {tab === 'system' && <SystemTab showCancelled={await showCancelledEvents(sb)} />}
        </SettingsTabs>
      </Suspense>
    </div>
  )
}
