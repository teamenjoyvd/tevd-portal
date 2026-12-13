'use client'

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { formatDate, formatDateTime } from '@/lib/format'
import type { TimelineEntry } from '@/lib/bp-journey'
import { Drawer } from '@/components/ui/drawer'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'

type Detail = {
  lead: { id: string; email: string; name: string | null; first_source: string; first_seen_at: string; owner_profile_id: string | null; member_profile_id: string | null }
  invitedBy: { id: string | null; name: string | null; first_at: string }[]
  timeline: TimelineEntry[]
}

const NONE = 'none'
const KINDS = new Set(['opened', 'form_started', 'submitted', 'result', 'zoom', 'join_pressed', 'page_error', 'registered',
  'join_clicked', 'in_meeting', 'email', 'email_delivered', 'email_bounced', 'owner_changed'])
const strong = { color: 'var(--text-primary)' }
const muted = { color: 'var(--text-secondary)' }

/** One person (2612-DEV-1028): every step, oldest first; changing the owner; purging. */
export function BpLeadDrawer({ leadId, owners, onClose }: { leadId: string | null; owners: { id: string; name: string }[]; onClose: () => void }) {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const detail = useQuery<Detail>({
    queryKey: ['admin-bp-lead', leadId],
    queryFn: () => apiClient(`/api/admin/bp/leads/${leadId}`),
    enabled: leadId !== null,
  })
  // null: not changed here, so the select shows the saved owner.
  const [edited, setEdited] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const owner = edited ?? detail.data?.lead.owner_profile_id ?? NONE
  const close = () => {
    setEdited(null)
    setNote('')
    onClose()
  }

  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['admin-bp-lead', leadId] }),
    qc.invalidateQueries({ queryKey: ['admin-bp-leads'] }),
  ])

  async function reassign() {
    setBusy(true)
    try {
      await apiClient(`/api/admin/bp/leads/${leadId}/owner`, {
        method: 'POST', body: JSON.stringify({ owner_id: owner === NONE ? null : owner, note: note || undefined }),
      })
      toast.success(t('admin.bp.saved'))
      await refresh()
      setEdited(null)
      setNote('')
    } catch {
      toast.error(t('admin.bp.failed'))
    } finally {
      setBusy(false)
    }
  }

  async function purge() {
    try {
      await apiClient(`/api/admin/bp/leads/${leadId}`, { method: 'DELETE' })
      toast.success(t('admin.bp.purged'))
      await qc.invalidateQueries({ queryKey: ['admin-bp-leads'] })
      close()
    } catch {
      toast.error(t('admin.bp.failed'))
    }
  }

  const lead = detail.data?.lead
  const label = (kind: string) => (KINDS.has(kind) ? t(`admin.bp.kind.${kind}` as TranslationKey) : kind)

  return (
    <Drawer open={leadId !== null} onClose={close} title={lead ? (lead.name ?? lead.email) : t('admin.bp.timeline')}>
      {detail.isError && <p role="alert" className="text-sm" style={{ color: 'var(--status-alert-fg)' }}>{t('admin.bp.error')}</p>}
      {lead && detail.data && (
        <div className="space-y-6" data-testid="bp-admin-lead">
          <div className="text-sm space-y-1">
            <p className="break-all" style={strong}>{lead.email}</p>
            <p style={muted}>
              {t(lead.first_source === 'direct' ? 'admin.bp.direct' : 'admin.bp.viaLink')} · {formatDate(lead.first_seen_at)}
              {lead.member_profile_id ? ` · ${t('admin.bp.member')}` : ''}
            </p>
            {detail.data.invitedBy.length > 0 && (
              <p style={muted}>{t('admin.bp.invitedBy')}: {detail.data.invitedBy.map((i) => i.name ?? '—').join(', ')}</p>
            )}
          </div>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold" style={strong}>{t('admin.bp.reassign')}</h3>
            <Select value={owner} onValueChange={setEdited}>
              <SelectTrigger className="w-full min-h-11" aria-label={t('admin.bp.owner')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('admin.bp.noOwner')}</SelectItem>
                {owners.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t('admin.bp.note')}
              aria-label={t('admin.bp.note')} className="rounded-control px-3 py-2 text-sm border min-h-11 w-full"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }} />
            <button type="button" disabled={busy || owner === (lead.owner_profile_id ?? NONE)} onClick={() => void reassign()}
              className="rounded-control px-4 py-2 text-sm font-semibold min-h-11 w-full text-on-accent disabled:opacity-40"
              style={{ backgroundColor: 'var(--brand-crimson)' }}>{t('admin.bp.save')}</button>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold" style={strong}>{t('admin.bp.timeline')}</h3>
            <ol className="space-y-2" data-testid="bp-admin-timeline">
              {detail.data.timeline.map((e, i) => (
                <li key={i} className="text-sm border-l-2 pl-3" style={{ borderColor: 'var(--border-default)' }}>
                  <span className="block text-xs" style={muted}>{formatDateTime(e.at)}{e.eventTitle ? ` · ${e.eventTitle}` : ''}</span>
                  <span style={strong}>{label(e.kind)}</span>
                  {e.detail && <span className="font-mono text-xs ml-2 break-all" style={muted}>{e.detail}</span>}
                </li>
              ))}
            </ol>
          </section>

          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button type="button" className="rounded-control px-4 py-2 text-sm font-semibold min-h-11 w-full border"
                style={{ borderColor: 'var(--status-alert-fg)', color: 'var(--status-alert-fg)' }}>{t('admin.bp.purge')}</button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('admin.bp.purge')}</AlertDialogTitle>
                <AlertDialogDescription>{t('admin.bp.purgeConfirm')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('admin.bp.cancel')}</AlertDialogCancel>
                <AlertDialogAction onClick={() => void purge()}>{t('admin.bp.purge')}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </Drawer>
  )
}
