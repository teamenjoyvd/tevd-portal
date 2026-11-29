'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter } from 'next/navigation'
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
import { formatDate, formatEur } from './components/memberDetailFormat'
import { TripsPanel } from './components/TripsPanel'
import { PaymentsPanel } from './components/PaymentsPanel'
import { RoleRequestsPanel } from './components/RoleRequestsPanel'

type MemberDetail = {
  profile: {
    id: string; first_name: string; last_name: string
    abo_number: string | null; role: string
    document_active_type: 'id' | 'passport'
    id_number: string | null; passport_number: string | null
    valid_through: string | null; created_at: string
    tree_nodes: { path: string; depth: number }[] | null
    primary_profile_id: string | null
  }
  los: Record<string, unknown> | null
  registrations: {
    id: string; status: string; created_at: string
    trip: { title: string; destination: string; start_date: string }
  }[]
  payments: {
    id: string; amount: number; transaction_date: string
    status: string; note: string | null
    trip: { title: string }
  }[]
  roleRequests: {
    id: string; role_label: string; status: string; created_at: string
    event: { title: string; start_time: string }
  }[]
}

type PartnerProfile = {
  profile: {
    id: string; first_name: string; last_name: string
    primary_profile_id: string | null
  }
}

function getExpiryState(v: string | null) {
  if (!v) return null
  const diff = (new Date(v).getTime() - Date.now()) / 86400000
  if (diff < 0) return 'critical'
  if (diff < 90) return 'critical'
  if (diff < 180) return 'warning'
  return 'ok'
}

const ROLES: Array<'admin' | 'core' | 'member' | 'guest'> = ['admin', 'core', 'member', 'guest']

const LOS_KEYS = [
  ['gpv', 'GPV'], ['ppv', 'PPV'], ['gbv', 'GBV'],
  ['bonus_percent', 'Bonus %'], ['group_size', 'Group size'],
  ['qualified_legs', 'Qualified legs'], ['customers', 'Customers'],
  ['annual_ppv', 'Annual PPV'], ['sponsoring', 'Sponsoring'],
]

// ── Partnership section ─────────────────────────────────────────────────────
// Hoisted to module scope — avoids React remount anti-pattern.
function PartnershipSection({
  profile,
  onDissolve,
  onPromote,
  isPending,
  t,
}: {
  profile: MemberDetail['profile']
  onDissolve: () => void
  onPromote: (primaryId: string, secondaryId: string) => void
  isPending: boolean
  t: ReturnType<typeof useLanguage>['t']
}) {
  const isSecondary = Boolean(profile.primary_profile_id)
  const partnerId = isSecondary ? profile.primary_profile_id! : null

  const { data: primaryData, isLoading: loadingPrimary } = useQuery<PartnerProfile>({
    queryKey: ['admin-member', partnerId],
    queryFn: () => fetch(`/api/admin/members/${partnerId}`).then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    }),
    enabled: isSecondary && !!partnerId,
  })

  const partnerName = isSecondary
    ? primaryData
      ? `${primaryData.profile.first_name} ${primaryData.profile.last_name}`.trim()
      : loadingPrimary ? t('admin.members.partnership.loadingPartner') : '—'
    : null

  if (isSecondary) {
    return (
      <div className="mt-4 pt-4 border-t border-border-default">
        <p className="text-xs font-semibold tracking-widest uppercase mb-3" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.members.partnership.sectionTitle')}
        </p>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t('admin.members.partnership.primary')}
            </p>
            <p className="text-sm font-medium mt-0.5" style={{ color: 'var(--text-primary)' }}>
              {partnerName}
            </p>
          </div>
          <div className="flex gap-2">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  disabled={isPending}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40 transition-opacity"
                  style={{ backgroundColor: 'var(--hover-surface)', color: 'var(--text-primary)' }}
                >
                  {t('admin.members.partnership.btn.promote')}
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('admin.members.partnership.promoteConfirmTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('admin.members.partnership.promoteConfirmDesc')}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t('admin.members.partnership.btn.cancel')}</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => onPromote(partnerId!, profile.id)}
                    style={{ backgroundColor: 'var(--brand-crimson)' }}
                  >
                    {t('admin.members.partnership.btn.confirmAction')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  disabled={isPending}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-40 transition-opacity"
                  style={{ backgroundColor: 'var(--status-alert-bg)', color: 'var(--status-alert-fg)' }}
                >
                  {t('admin.members.partnership.btn.dissolve')}
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('admin.members.partnership.dissolveConfirmTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t('admin.members.partnership.dissolveConfirmDesc').replace(
                      '{{name}}',
                      `${profile.first_name} ${profile.last_name}`.trim()
                    )}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t('admin.members.partnership.btn.cancel')}</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => onDissolve()}
                    style={{ backgroundColor: 'var(--brand-crimson)' }}
                  >
                    {t('admin.members.partnership.btn.confirmAction')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      </div>
    )
  }

  return null
}

export default function MemberDetailPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const qc = useQueryClient()
  const { t } = useLanguage()
  const [editRole, setEditRole] = useState(false)
  const [selectedRole, setSelectedRole] = useState<string>('')

  const { data, isLoading } = useQuery<MemberDetail>({
    queryKey: ['admin-member', id],
    queryFn: () => fetch(`/api/admin/members/${id}`).then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    }),
  })

  const updateMutation = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      const r = await fetch(`/api/admin/members/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = await r.json()
      // Await invalidations inside mutationFn so isPending remains true
      // until the cache is fresh — prevents Save button re-enabling prematurely.
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['admin-member', id] }),
        qc.invalidateQueries({ queryKey: ['admin-members'] }),
      ])
      return data
    },
    onSuccess: () => {
      setEditRole(false)
    },
  })

  const promoteMutation = useMutation({
    mutationFn: ({ primaryId, secondaryId }: { primaryId: string; secondaryId: string }) =>
      fetch(`/api/admin/members/${primaryId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'promote_to_primary', secondary_id: secondaryId }),
      }).then(async r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      }),
    onSuccess: (_data, { primaryId }) => {
      qc.invalidateQueries({ queryKey: ['admin-member', id] })
      qc.invalidateQueries({ queryKey: ['admin-member', primaryId] })
      qc.invalidateQueries({ queryKey: ['admin-members'] })
    },
  })

  const handleDissolve = () => {
    updateMutation.mutate({ action: 'dissolve_partnership' })
  }

  const handlePromote = (primaryId: string, secondaryId: string) => {
    promoteMutation.mutate({ primaryId, secondaryId })
  }

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="h-24 rounded-2xl animate-pulse"
            style={{ backgroundColor: 'var(--hover-surface)' }} />
        ))}
      </div>
    )
  }

  if (!data?.profile) return null
  const { profile, los, registrations, payments, roleRequests } = data

  const isSecondary = Boolean(profile.primary_profile_id)

  const expiry = getExpiryState(profile.valid_through)
  const docNumber = profile.document_active_type === 'passport'
    ? profile.passport_number
    : profile.id_number

  const totalPaid = payments
    .filter(p => p.status === 'completed')
    .reduce((sum, p) => sum + p.amount, 0)

  const isPending = updateMutation.isPending || promoteMutation.isPending

  return (
    <div className="p-6">
      {/* Back */}
      <button
        onClick={() => router.back()}
        className="flex items-center gap-1.5 text-sm mb-6 hover:opacity-70 transition-opacity"
        style={{ color: 'var(--text-secondary)' }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
        Members
      </button>

      {/* Identity card */}
      <div className="bg-bg-card rounded-2xl border border-border-default shadow-sm p-5 mb-4">
        <div className="flex items-start gap-4">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center text-xl font-bold flex-shrink-0"
            style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-primary)' }}
          >
            {profile.first_name[0]}{profile.last_name[0]}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-display text-2xl font-semibold" style={{ color: 'var(--text-primary)' }}>
                {profile.first_name} {profile.last_name}
              </h1>
              {isSecondary && (
                <span
                  className="text-[10px] font-semibold px-2 py-0.5 rounded-control flex-shrink-0"
                  style={{ backgroundColor: 'var(--hover-surface)', color: 'var(--text-secondary)' }}
                >
                  {t('admin.members.table.coOwnerBadge')}
                </span>
              )}
            </div>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              ABO: <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {profile.abo_number ?? '—'}
              </span>
              {profile.tree_nodes?.[0] && (
                <> · Depth {profile.tree_nodes[0].depth}</>
              )}
            </p>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Member since {formatDate(profile.created_at)}
            </p>
          </div>
        </div>

        {/* Role editor */}
        <div className="mt-4 pt-4 border-t border-border-default">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold tracking-widest uppercase"
              style={{ color: 'var(--text-secondary)' }}>
              Role
            </p>
            {!editRole ? (
              <button
                onClick={() => { setEditRole(true); setSelectedRole(profile.role) }}
                className="text-xs font-medium"
                style={{ color: 'var(--status-alert-fg)' }}
              >
                Edit
              </button>
            ) : (
              <button
                onClick={() => setEditRole(false)}
                className="text-xs" style={{ color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
            )}
          </div>
          {editRole ? (
            <div className="flex gap-2 flex-wrap">
              {ROLES.map(r => (
                <button
                  key={r}
                  onClick={() => setSelectedRole(r)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: selectedRole === r ? 'var(--text-primary)' : 'var(--hover-surface)',
                    color: selectedRole === r ? 'var(--bg-global)' : 'var(--text-secondary)',
                  }}
                >
                  {r}
                </button>
              ))}
              <button
                onClick={() => updateMutation.mutate({ role: selectedRole })}
                disabled={updateMutation.isPending || selectedRole === profile.role}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-on-accent disabled:opacity-40"
                style={{ backgroundColor: 'var(--brand-crimson)' }}
              >
                Save
              </button>
            </div>
          ) : (
            <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {profile.role}
            </span>
          )}
        </div>

        {/* Partnership section — only for secondary profiles */}
        {isSecondary && (
          <PartnershipSection
            profile={profile}
            onDissolve={handleDissolve}
            onPromote={handlePromote}
            isPending={isPending}
            t={t}
          />
        )}
      </div>

      {/* Document */}
      <div className="bg-bg-card rounded-2xl border border-border-default shadow-sm p-5 mb-4">
        <p className="text-xs font-semibold tracking-widest uppercase mb-3"
          style={{ color: 'var(--text-secondary)' }}>
          Travel document
        </p>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {profile.document_active_type === 'passport' ? 'Passport' : 'National ID'}
              {docNumber && (
                <span className="ml-2 font-mono text-xs font-normal"
                  style={{ color: 'var(--text-secondary)' }}>
                  {docNumber}
                </span>
              )}
            </p>
            {profile.valid_through && (
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                Valid through {formatDate(profile.valid_through)}
              </p>
            )}
          </div>
          {expiry && expiry !== 'ok' && (
            <span
              className="text-xs font-semibold px-2.5 py-1 rounded-control"
              style={{
                backgroundColor: expiry === 'critical' ? 'var(--status-alert-bg)' : 'var(--status-pending-bg)',
                color: expiry === 'critical' ? 'var(--brand-crimson)' : 'var(--status-pending-fg)',
              }}
            >
              {expiry === 'critical' ? 'Expiring soon' : 'Check needed'}
            </span>
          )}
        </div>
      </div>

      {/* LOS data */}
      {los && (
        <div className="bg-bg-card rounded-2xl border border-border-default shadow-sm p-5 mb-4">
          <p className="text-xs font-semibold tracking-widest uppercase mb-3"
            style={{ color: 'var(--text-secondary)' }}>
            LOS data
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {LOS_KEYS.map(([key, label]) => (
              <div key={key}>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{label}</p>
                <p className="text-sm font-semibold mt-0.5" style={{ color: 'var(--text-primary)' }}>
                  {String(los[key] ?? '—')}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <TripsPanel registrations={registrations} totalPaid={totalPaid} />
      <PaymentsPanel payments={payments} />
      <RoleRequestsPanel roleRequests={roleRequests} />
    </div>
  )
}
