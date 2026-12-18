'use client'

import { ErrorScreen } from '@/components/layout/ErrorScreen'

/** 2612-DEV-1080: pages outside the dashboard (tickets, /bp, sign-in) have no site header, so the error screen brings the logo. */
export default function RootError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorScreen {...props} withBrand />
}
