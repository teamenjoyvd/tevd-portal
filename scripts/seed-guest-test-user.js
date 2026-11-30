#!/usr/bin/env node

/**
 * Seeds a guest test user (guest_registrations row) on DEV Supabase for testing
 * guest workflows without needing to go through the public registration form.
 *
 * Idempotent: looks up by (event_id, email) before creating. Re-running updates
 * the existing row with a fresh token and expiry.
 *
 * SAFETY: refuses to run unless NEXT_PUBLIC_SUPABASE_URL points at a local
 * instance (127.0.0.1/localhost) or the hosted DEV project
 * (iymwxdewcpvpjgzewtzk) — this must never write to prod/preview Supabase.
 */

const { createClient } = require('@supabase/supabase-js')
const { randomBytes } = require('crypto')

// Plain `node` does not auto-load env files. The order is Next.js's and lives in
// exactly one place — see scripts/lib/env-files.js (2608-DEV-730). Seed scripts
// are development tooling, so they load the development chain:
// .env.development.local first, then .env.local, never overwriting an already-set var.
const { loadEnvFiles } = require('./lib/env-files')

const root = process.cwd()
loadEnvFiles(root, 'development')

const GUEST_EMAIL = process.env.E2E_GUEST_EMAIL || 'e2e-guest-tevd-portal@example.com'
const GUEST_NAME = 'E2E Guest'

// Supabase project ID for DEV/preview — this script must never write to prod.
const { isSafeSupabaseTarget } = require('./lib/safe-supabase-target')

// Same formula as POST /api/admin/calendar (app/api/admin/calendar/route.ts).
function weekNumber(date) {
  const startOfYear = new Date(date.getFullYear(), 0, 1)
  return Math.ceil(((date.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7)
}

async function main() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
  if (!isSafeSupabaseTarget(supabaseUrl)) {
    console.error(
      `seed-guest-test-user: refusing to run — NEXT_PUBLIC_SUPABASE_URL ("${supabaseUrl}") ` +
        'is not a local instance or the hosted DEV project. This script must never write to prod/preview Supabase.',
    )
    process.exitCode = 1
    return
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) {
    console.error('seed-guest-test-user: SUPABASE_SERVICE_ROLE_KEY is not set.')
    process.exitCode = 1
    return
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey)
  console.log(`seed-guest-test-user: using Supabase URL: ${supabaseUrl}`)

  // Find or create a test event
  let event = null

  // A guest-registration event that has not ended yet: what
  // e2e/guest-invite.spec.ts looks for (end_time > now). Reusing one that has
  // already ended left the spec with no fixture, so it skipped (2611-DEV-892).
  const { data: existingEvent, error: lookupError } = await supabase
    .from('calendar_events')
    .select('id, title, end_time, allow_guest_registration')
    .eq('allow_guest_registration', true)
    .gt('end_time', new Date().toISOString())
    .order('end_time', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error(`seed-guest-test-user: event lookup failed — ${lookupError.message}`)
    process.exitCode = 1
    return
  }

  if (existingEvent) {
    event = existingEvent
    console.log(`seed-guest-test-user: using existing event "${event.title}" (${event.id})`)
  } else {
    // None: create a dedicated test event rather than switch guest
    // registration on for someone else's event.
    const startTime = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) // 7 days from now
    const endTime = new Date(startTime.getTime() + 2 * 60 * 60 * 1000) // 2 hours duration

    try {
      const { data: newEvent, error: createError } = await supabase
        .from('calendar_events')
        .insert({
          title: 'E2E Guest Test Event',
          description: 'Auto-generated test event for guest registration testing',
          start_time: startTime.toISOString(),
          end_time: endTime.toISOString(),
          allow_guest_registration: true,
          is_all_day: false,
          // NOT NULL; computed the same way as POST /api/admin/calendar.
          week_number: weekNumber(startTime),
        })
        .select()
        .single()

      if (createError) {
        console.error(`seed-guest-test-user: failed to create test event — ${createError.message}`)
        process.exitCode = 1
        return
      }

      event = newEvent
      console.log(`seed-guest-test-user: created test event "${event.title}" (${event.id})`)
    } catch (err) {
      console.error(`seed-guest-test-user: network error creating event —`, err.message)
      console.error('  Make sure you have network access and Supabase credentials are valid.')
      process.exitCode = 1
      return
    }
  }

  // Create or update guest registration
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(new Date(event.end_time).getTime() + 3 * 60 * 60 * 1000).toISOString()

  const { data: registration, error } = await supabase
    .from('guest_registrations')
    .upsert(
      {
        event_id: event.id,
        email: GUEST_EMAIL,
        name: GUEST_NAME,
        token,
        expires_at: expiresAt,
        lang: 'en',
        cancelled_at: null,
      },
      { onConflict: 'event_id,email', ignoreDuplicates: false }
    )
    .select()
    .single()

  if (error) {
    console.error(`seed-guest-test-user: upsert failed — ${error.message}`)
    process.exitCode = 1
    return
  }

  const magicLink = `${supabaseUrl.replace('/rest/v1', '')}/events/${event.id}/join?token=${token}`
  console.log(`seed-guest-test-user: guest ready — ${GUEST_EMAIL}`)
  console.log(`  Event: "${event.title}" (${event.id})`)
  console.log(`  Magic link: ${magicLink}`)
}

main().catch((err) => {
  console.error('seed-guest-test-user: failed —', err)
  process.exitCode = 1
})
