import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { fetchJson } from '@/lib/utils/fetchJson'
import type { NotificationType } from '@/lib/notifications/registry'
import { PAGE_SIZE, buildFeedSearch, type FeedFilters } from '@/lib/notifications/feed-query'
import type { PreferenceState } from '@/lib/notifications/preferences'

export type Notification = {
  id: string
  profile_id: string
  is_read: boolean
  type: NotificationType
  title: string
  message: string
  action_url: string | null
  created_at: string
  deleted_at: string | null
}

// Every notification query sits under ['notifications'], so the existing
// `invalidateQueries({ queryKey: ['notifications'] })` calls elsewhere in the
// app (approval hub, trip registration) refresh all of them.
const ROOT = ['notifications'] as const
const COUNT_KEY = [...ROOT, 'unread-count'] as const
const RECENT_KEY = (limit: number) => [...ROOT, 'recent', limit] as const
const FEED_KEY = (filters: FeedFilters) => [...ROOT, 'feed', filters] as const
const PREFS_KEY = ['notification-preferences'] as const

// -- Reads --------------------------------------------------------------------

/** Unread count for the header bell: a head-only count, polled. */
export function useUnreadCount(): number {
  const { data } = useQuery({
    queryKey: COUNT_KEY,
    queryFn: () => fetchJson<{ count: number }>('/api/notifications/unread-count'),
    refetchInterval: 30_000,
  })
  return data?.count ?? 0
}

/** The newest few rows, for the bell popup. Fetched when the popup opens. */
export function useRecentNotifications(limit = 5) {
  return useQuery({
    queryKey: RECENT_KEY(limit),
    queryFn: () => fetchJson<Notification[]>(`/api/notifications?limit=${limit}`),
    staleTime: 0,
  })
}

/**
 * The /notifications feed: filtered on the server, paged by created_at. The
 * cursor is inclusive (see GET /api/notifications), so rows repeated across a
 * page break are dropped here by id.
 */
export function useNotificationFeed(filters: FeedFilters) {
  const query = useInfiniteQuery({
    queryKey: FEED_KEY(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      fetchJson<Notification[]>(`/api/notifications?${buildFeedSearch(filters, PAGE_SIZE, pageParam)}`),
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.length < PAGE_SIZE) return undefined
      const last = lastPage[lastPage.length - 1]
      // A full page that brought nothing new means a run of identical
      // timestamps longer than a page: stop rather than loop.
      const seen = new Set(allPages.slice(0, -1).flat().map(n => n.id))
      if (lastPage.every(n => seen.has(n.id))) return undefined
      return last.created_at
    },
    // A filter change keeps the current rows on screen until the new ones
    // arrive, instead of flashing the skeleton and unmounting every row (and
    // any row menu that is open).
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
  const seen = new Set<string>()
  const items = (query.data?.pages ?? []).flat().filter(n => (seen.has(n.id) ? false : (seen.add(n.id), true)))
  return { ...query, items }
}

// -- Cache helpers ------------------------------------------------------------

type Edit = (n: Notification) => Notification | null

function applyToList(list: Notification[] | undefined, edit: Edit): Notification[] | undefined {
  if (!list) return list
  return list.flatMap(n => {
    const next = edit(n)
    return next ? [next] : []
  })
}

/**
 * Apply an optimistic edit to every cached list (popup and each feed filter)
 * and to the unread count. Returns a snapshot to restore on error.
 */
async function optimistic(qc: QueryClient, edit: Edit, countDelta: (before: Notification[]) => number) {
  await qc.cancelQueries({ queryKey: ROOT })
  const snapshot = qc.getQueriesData({ queryKey: ROOT })

  // Count from one de-duplicated view of every cached row.
  const known = new Map<string, Notification>()
  for (const [, data] of snapshot) {
    const rows = Array.isArray(data) ? data : (data as InfiniteData<Notification[]> | undefined)?.pages?.flat()
    for (const n of rows ?? []) if (n && typeof n === 'object' && 'id' in n) known.set(n.id, n)
  }
  const delta = countDelta([...known.values()])

  qc.setQueriesData<Notification[]>({ queryKey: [...ROOT, 'recent'] }, old => applyToList(old, edit))
  qc.setQueriesData<InfiniteData<Notification[]>>({ queryKey: [...ROOT, 'feed'] }, old =>
    old ? { ...old, pages: old.pages.map(p => applyToList(p, edit) ?? []) } : old,
  )
  if (delta !== 0) {
    qc.setQueryData<{ count: number }>(COUNT_KEY, old => (old ? { count: Math.max(0, old.count + delta) } : old))
  }
  return snapshot
}

function restore(qc: QueryClient, snapshot: [QueryKey, unknown][] | undefined) {
  for (const [key, data] of snapshot ?? []) qc.setQueryData(key, data)
}

function useNotificationMutation<V>(
  mutationFn: (vars: V) => Promise<unknown>,
  edit: (vars: V) => Edit,
  countDelta: (vars: V, before: Notification[]) => number,
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn,
    onMutate: async (vars: V) => ({ snapshot: await optimistic(qc, edit(vars), b => countDelta(vars, b)) }),
    onError: (_err, _vars, ctx) => restore(qc, ctx?.snapshot),
    onSettled: () => qc.invalidateQueries({ queryKey: ROOT }),
  })
}

const json = (body: unknown): RequestInit => ({
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

// -- Writes -------------------------------------------------------------------

export function useSetRead() {
  return useNotificationMutation<{ id: string; read: boolean }>(
    ({ id, read }) => fetchJson(`/api/notifications/${id}`, { method: 'PATCH', ...json({ is_read: read }) }),
    ({ id, read }) => n => (n.id === id ? { ...n, is_read: read } : n),
    ({ id, read }, before) => {
      const n = before.find(x => x.id === id)
      if (!n || n.is_read === read) return 0
      return read ? -1 : 1
    },
  )
}

export function useDeleteNotification() {
  return useNotificationMutation<string>(
    id => fetchJson(`/api/notifications/${id}`, { method: 'PATCH', ...json({ deleted: true }) }),
    id => n => (n.id === id ? null : n),
    (id, before) => (before.find(x => x.id === id && !x.is_read) ? -1 : 0),
  )
}

export function useMarkAllRead() {
  const qc = useQueryClient()
  return useNotificationMutation<void>(
    () => fetchJson('/api/notifications/read-all', { method: 'POST' }),
    () => n => ({ ...n, is_read: true }),
    () => -(qc.getQueryData<{ count: number }>(COUNT_KEY)?.count ?? 0),
  )
}

export function useClearAllNotifications() {
  const qc = useQueryClient()
  return useNotificationMutation<void>(
    () => fetchJson('/api/notifications', { method: 'DELETE', ...json({ all: true }) }),
    () => () => null,
    () => -(qc.getQueryData<{ count: number }>(COUNT_KEY)?.count ?? 0),
  )
}

// -- Preferences --------------------------------------------------------------

export function useNotificationPreferences(enabled = true) {
  return useQuery({
    queryKey: PREFS_KEY,
    queryFn: () => fetchJson<PreferenceState>('/api/notifications/preferences'),
    enabled,
  })
}

export function useSavePreferences() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (state: PreferenceState) =>
      fetchJson<PreferenceState>('/api/notifications/preferences', { method: 'PUT', ...json(state) }),
    onMutate: async (state: PreferenceState) => {
      await qc.cancelQueries({ queryKey: PREFS_KEY })
      const prev = qc.getQueryData<PreferenceState>(PREFS_KEY)
      qc.setQueryData(PREFS_KEY, state)
      return { prev }
    },
    onError: (_err, _state, ctx) => {
      if (ctx?.prev) qc.setQueryData(PREFS_KEY, ctx.prev)
    },
    onSuccess: saved => qc.setQueryData(PREFS_KEY, saved),
  })
}
