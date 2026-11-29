'use client'

import { useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Trash2, Upload } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { useSignedUpload } from '@/lib/hooks/useSignedUpload'

// ── Types ────────────────────────────────────────────────────────

type Attachment = {
  id: string
  file_name: string
  // file_url stores the storage path (not a public URL) after the bucket was made private.
  // Use /api/admin/trips/[tripId]/attachments/[id]/download for reading.
  file_url: string
  file_type: 'pdf' | 'image'
  sort_order: number
  created_at: string
}

// Supabase free tier global ceiling — trip-attachments bucket has no per-bucket limit
const MAX_FILE_SIZE = 50 * 1024 * 1024 // 50 MB

// ── Component ────────────────────────────────────────────────────

export function TripFilesSection({ tripId }: { tripId: string }) {
  const qc = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  // Optimistic entries appended on upload; cleared when server query resolves with real ids.
  // file_url on optimistic rows is the storage path (returned as `url` from confirm).
  const [optimistic, setOptimistic] = useState<Attachment[]>([])
  const [sizeError, setSizeError] = useState<string | null>(null)
  const { t } = useLanguage()

  const { upload, uploading, error: uploadError } = useSignedUpload(
    `/api/admin/trips/${tripId}/upload-url`
  )

  const { data: serverAttachments = [], isLoading } = useQuery<Attachment[]>({
    queryKey: ['trip-attachments-admin', tripId],
    queryFn: () =>
      fetch(`/api/admin/trips/${tripId}/attachments`).then(async r => {
        if (!r.ok) throw new Error((await r.json()).error)
        return r.json()
      }),
  })

  // Remove confirmed optimistic entries post-render.
  // Dedup by file_url (storage path) — works because confirm now returns path as url,
  // so optimistic file_url === server file_url after the row lands.
  useEffect(() => {
    if (serverAttachments.length > 0) {
      setOptimistic(prev => prev.filter(o => !serverAttachments.some(s => s.file_url === o.file_url)))
    }
  }, [serverAttachments])

  // Merge: show server list + any optimistic entries not yet in server list
  const attachments = [
    ...serverAttachments,
    ...optimistic.filter(o => !serverAttachments.find(s => s.file_url === o.file_url)),
  ]

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setSizeError(null)
    if (file.size > MAX_FILE_SIZE) {
      setSizeError(t('trips.error_file_too_large'))
      return
    }
    try {
      const { url } = await upload(file)
      // url is now a storage path — used only for optimistic dedup, not as an href
      setOptimistic(prev => [
        ...prev,
        {
          id: `optimistic-${crypto.randomUUID()}`,
          file_name: file.name,
          file_url: url,
          file_type: file.type === 'application/pdf' ? 'pdf' : 'image',
          sort_order: attachments.length,
          created_at: new Date().toISOString(),
        },
      ])
      qc.invalidateQueries({ queryKey: ['trip-attachments-admin', tripId] })
    } catch { /* uploadError state handles render */ }
  }

  const deleteMutation = useMutation({
    mutationFn: async (attachmentId: string) => {
      const r = await fetch(`/api/admin/trips/${tripId}/attachments/${attachmentId}`, {
        method: 'DELETE',
      })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Failed to delete')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['trip-attachments-admin', tripId] }),
  })

  return (
    <section
      className="rounded-2xl p-5 space-y-4"
      style={{ backgroundColor: 'var(--bg-card)', border: '1px solid var(--border-default)' }}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('trips.files')}
        </h2>
        <button
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-on-accent hover:opacity-90 transition-opacity disabled:opacity-50"
          style={{ backgroundColor: 'var(--brand-crimson)' }}
        >
          <Upload size={13} />
          {uploading ? t('trips.uploading') : t('trips.upload')}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,image/*"
          className="hidden"
          onChange={handleFileChange}
        />
      </div>

      {sizeError && (
        <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{sizeError}</p>
      )}
      {uploadError && (
        <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{uploadError}</p>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {[...Array(2)].map((_, i) => (
            <div key={i} className="h-10 rounded-container animate-pulse" style={{ backgroundColor: 'var(--hover-surface)' }} />
          ))}
        </div>
      ) : attachments.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No files uploaded yet.</p>
      ) : (
        <ul className="space-y-2">
          {attachments.map(a => {
            const isOptimistic = a.id.startsWith('optimistic-')
            return (
              <li
                key={a.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-container"
                style={{ backgroundColor: 'var(--bg-global)', border: '1px solid var(--border-default)' }}
              >
                {isOptimistic ? (
                  // Optimistic row: no real id yet, download link unavailable
                  <span
                    className="text-sm truncate"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {a.file_name}
                  </span>
                ) : (
                  <a
                    href={`/api/admin/trips/${tripId}/attachments/${a.id}/download`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm truncate hover:underline"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {a.file_name}
                  </a>
                )}
                <button
                  onClick={() => !isOptimistic && setDeleteTarget({ id: a.id, name: a.file_name })}
                  disabled={isOptimistic}
                  className="flex-shrink-0 hover:opacity-70 transition-opacity disabled:opacity-30"
                  style={{ color: 'var(--status-alert-fg)' }}
                  aria-label={`Delete ${a.file_name}`}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete file?</AlertDialogTitle>
            <AlertDialogDescription>
              &ldquo;{deleteTarget?.name}&rdquo; will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('trips.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) deleteMutation.mutate(deleteTarget.id)
                setDeleteTarget(null)
              }}
            >
              {t('trips.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
