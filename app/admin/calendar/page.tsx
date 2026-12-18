import { Suspense } from 'react'
import AdminCalendarClient from './components/AdminCalendarClient'

export default function AdminCalendarPage() {
  // Suspense: the client reads ?edit= (2612-DEV-1076).
  return (
    <Suspense>
      <AdminCalendarClient />
    </Suspense>
  )
}
