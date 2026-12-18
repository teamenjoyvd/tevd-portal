'use client'

import { ErrorScreen } from '@/components/layout/ErrorScreen'

export default function DashboardError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorScreen {...props} />
}
