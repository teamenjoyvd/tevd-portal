'use client'

import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { useNotificationPreferences, useSavePreferences } from '@/lib/hooks/useNotifications'
import { CATEGORIES, toneStyle, type CategoryId } from '@/lib/notifications/registry'
import type { PreferenceState } from '@/lib/notifications/preferences'
import { CATEGORY_ICONS } from './category-icons'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Member notification settings (2611-DEV-881). Every switch saves on change.
 * In-app switches are enforced in the database for every producer; email
 * switches by sendNotificationEmail. Transactional mail is never affected.
 */
export default function PreferencesSheet({ open, onOpenChange }: Props) {
  const { t } = useLanguage()
  const { data: prefs, isLoading, isError, refetch } = useNotificationPreferences(open)
  const save = useSavePreferences()

  function update(next: PreferenceState) {
    save.mutate(next, { onError: () => toast.error(t('notif.prefs.saveError')) })
  }

  function setCategory(id: CategoryId, channel: 'inApp' | 'email', value: boolean) {
    if (!prefs) return
    update({ ...prefs, categories: { ...prefs.categories, [id]: { ...prefs.categories[id], [channel]: value } } })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" aria-describedby="notif-prefs-desc">
        <SheetHeader>
          <div className="min-w-0">
            <SheetTitle>{t('notif.prefs.title')}</SheetTitle>
            <SheetDescription id="notif-prefs-desc" className="mt-0.5">{t('notif.prefs.subtitle')}</SheetDescription>
          </div>
          <SheetClose asChild>
            <button type="button" aria-label={t('notif.cancel')}
              className="w-9 h-9 flex items-center justify-center rounded-control hover:bg-hover-surface flex-shrink-0"
              style={{ color: 'var(--text-secondary)' }}>
              <X size={18} />
            </button>
          </SheetClose>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
          {isLoading ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map(i => (
                <div key={i} className="h-14 rounded-container animate-pulse" style={{ backgroundColor: 'var(--skeleton-base)' }} />
              ))}
            </div>
          ) : isError || !prefs ? (
            <div className="text-center py-10">
              <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{t('notif.prefs.loadError')}</p>
              <button type="button" onClick={() => refetch()} className="text-sm mt-2 hover:underline" style={{ color: 'var(--status-alert-fg)' }}>
                {t('notif.retry')}
              </button>
            </div>
          ) : (
            <>
              <div className="rounded-container border divide-y" style={{ borderColor: 'var(--border-default)' }}>
                <MasterRow
                  id="notif-pref-inapp"
                  label={t('notif.prefs.inAppAll')}
                  hint={t('notif.prefs.inAppAll.hint')}
                  checked={prefs.inAppEnabled}
                  onChange={v => update({ ...prefs, inAppEnabled: v })}
                />
                <MasterRow
                  id="notif-pref-email"
                  label={t('notif.prefs.emailAll')}
                  hint={t('notif.prefs.emailAll.hint')}
                  checked={prefs.emailEnabled}
                  onChange={v => update({ ...prefs, emailEnabled: v })}
                />
              </div>

              <div className="flex items-end justify-between mt-7 mb-2 px-1">
                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  {t('notif.prefs.byType')}
                </h3>
                <div className="flex text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }} aria-hidden>
                  <span className="w-14 text-center">{t('notif.prefs.inApp')}</span>
                  <span className="w-14 text-center">{t('notif.prefs.email')}</span>
                </div>
              </div>

              <ul className="rounded-container border divide-y" style={{ borderColor: 'var(--border-default)' }}>
                {CATEGORIES.map(c => {
                  const state = prefs.categories[c.id]
                  const Icon = CATEGORY_ICONS[c.id]
                  const tone = toneStyle(c.tone)
                  return (
                    <li key={c.id} className="flex items-center gap-3 px-3 py-3" style={{ borderColor: 'var(--border-default)' }}>
                      <span className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center"
                        style={{ backgroundColor: tone.bg, color: tone.color }} aria-hidden>
                        <Icon size={15} strokeWidth={1.8} />
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t(c.label)}</span>
                        <span className="block text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t(c.hint)}</span>
                      </span>
                      <ChannelCell
                        label={`${t(c.label)}: ${t('notif.prefs.inApp')}`}
                        value={state.inApp}
                        masterOn={prefs.inAppEnabled}
                        onChange={v => setCategory(c.id, 'inApp', v)}
                        naLabel={t('notif.prefs.notAvailable')}
                      />
                      <ChannelCell
                        label={`${t(c.label)}: ${t('notif.prefs.email')}`}
                        value={state.email}
                        masterOn={prefs.emailEnabled}
                        onChange={v => setCategory(c.id, 'email', v)}
                        naLabel={t('notif.prefs.notAvailable')}
                      />
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function MasterRow({ id, label, hint, checked, onChange }: {
  id: string
  label: string
  hint: string
  checked: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5" style={{ borderColor: 'var(--border-default)' }}>
      <label htmlFor={id} className="flex-1 min-w-0 cursor-pointer">
        <span className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{label}</span>
        <span className="block text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>{hint}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  )
}

function ChannelCell({ label, value, masterOn, onChange, naLabel }: {
  label: string
  value: boolean | null
  masterOn: boolean
  onChange: (v: boolean) => void
  naLabel: string
}) {
  return (
    <span className="w-14 flex justify-center flex-shrink-0">
      {value === null ? (
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }} title={naLabel}>
          <span aria-hidden>–</span>
          <span className="sr-only">{`${label}: ${naLabel}`}</span>
        </span>
      ) : (
        // With the channel's master switch off, the row shows off and cannot
        // be changed; its own setting is kept for when the master comes back.
        <Switch aria-label={label} checked={masterOn && value} disabled={!masterOn} onCheckedChange={onChange} />
      )}
    </span>
  )
}
