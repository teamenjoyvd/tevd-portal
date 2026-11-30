'use client'

import { CheckCheck, Settings2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { useClearAllNotifications, useMarkAllRead, useUnreadCount } from '@/lib/hooks/useNotifications'

type Props = {
  hasItems: boolean
  onOpenSettings: () => void
}

const TOOL = 'h-9 inline-flex items-center gap-1.5 px-2.5 rounded-control text-sm font-medium transition-colors hover:bg-hover-surface disabled:opacity-50'

export default function NotificationToolbar({ hasItems, onOpenSettings }: Props) {
  const { t } = useLanguage()
  const unread = useUnreadCount()
  const markAllRead = useMarkAllRead()
  const clearAll = useClearAllNotifications()
  const fail = () => toast.error(t('notif.actionError'))

  return (
    <div className="flex items-center justify-between gap-2 mb-5 min-h-9">
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }} aria-live="polite">
        {unread > 0 ? t('notif.unread').replace('{n}', String(unread)) : ''}
      </p>
      <div className="flex items-center gap-1">
        {unread > 0 && (
          <button type="button" onClick={() => markAllRead.mutate(undefined, { onError: fail })}
            disabled={markAllRead.isPending} className={TOOL} style={{ color: 'var(--status-alert-fg)' }}>
            <CheckCheck size={16} aria-hidden />
            <span className="hidden sm:inline">{t('notif.markAllRead')}</span>
            <span className="sr-only sm:hidden">{t('notif.markAllRead')}</span>
          </button>
        )}
        {hasItems && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button type="button" disabled={clearAll.isPending} className={TOOL} style={{ color: 'var(--text-secondary)' }}>
                <Trash2 size={16} aria-hidden />
                <span className="hidden sm:inline">{t('notif.clearAll')}</span>
                <span className="sr-only sm:hidden">{t('notif.clearAll')}</span>
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('notif.clearAll.title')}</AlertDialogTitle>
                <AlertDialogDescription>{t('notif.clearAll.body')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('notif.cancel')}</AlertDialogCancel>
                <AlertDialogAction onClick={() => clearAll.mutate(undefined, { onError: fail })}>
                  {t('notif.clearAll')}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <button type="button" onClick={onOpenSettings} className={TOOL} style={{ color: 'var(--text-secondary)' }}
          aria-label={t('notif.prefs.title')}>
          <Settings2 size={16} aria-hidden />
        </button>
      </div>
    </div>
  )
}
