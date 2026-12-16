import { defineConfig, devices } from '@playwright/test'
import { loadEnvFiles } from './scripts/lib/env-files'
import { fakeEnv } from './e2e/fakes/env'
import { FAKE_URL } from './e2e/fakes/config.mjs'

// Playwright's own process (globalSetup + tests) does not inherit Next's env
// loading, so the authenticated project's Clerk/Supabase clients would see no
// keys. Load env files in Next precedence (.env.development.local first, then
// .env.local), never overwriting already-set vars. No-op when files are absent
// (contributor machines / preview-smoke) — keeps other projects unaffected.
//
// The order itself lives in scripts/lib/env-files.js (2608-DEV-730), shared with
// check-env and every seed script, so Playwright cannot drift from what the app
// and the seeds resolve.
loadEnvFiles(process.cwd(), 'development')

// BASE_URL set (e.g. the preview-smoke workflow pointing at a Vercel preview)
// -> test that deployment and start no local server.
const baseURL = process.env.BASE_URL ?? 'http://localhost:3400'

// Vercel "Protection Bypass for Automation": deployment protection (SSO)
// otherwise redirects CI to a vercel.com login page. When the secret is set
// (preview-smoke.yml), globalSetup bootstraps a _vercel_jwt bypass cookie
// into this storage state, which tests then load. Cookie, not a header on
// every request — see vercelBypassSetup() in e2e/global-setup.ts for why.
const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET

// Specs that need Clerk auth + local Supabase, routed to the 'authenticated'
// project and excluded from 'mobile-390'/'desktop' (which run against a live
// Vercel Preview with no Clerk secrets, so clerk.signIn() fails outright).
// Named once so a new authenticated spec can't be added to one list and
// silently omitted from the other two.
const AUTHENTICATED_SPECS = /(admin-auth|admin-mobile-auth|admin-tickets-auth|los-submission-auth|profile-bento-auth|payments-on-behalf|payments-guest|event-registrations-auth|member-role-cancel-auth|admin-cancel-event-auth|admin-zoom-discovery-auth|admin-reminders-auth|admin-insights-auth|admin-unmatched-auth|roles-board-auth|notifications-auth|install-app-auth|admin-calendar-list-auth|admin-email-preview-auth|email-language-auth)\.spec\.ts/

// 2612-DEV-1028: CI runs every project on a production build (E2E_SERVER=production,
// scripts/e2e-server.js). Under load the dev runtime starts failing ticketed
// pages for good, and the ticketing specs alone now make enough registrations
// to get there. The separate projects below are what met it first.
const PRODUCTION_SERVER = process.env.E2E_SERVER === 'production'

// Own project, run on its own server: after the other authenticated specs, Next
// 16.2.10's dev runtime fails to render ticketed event pages ("Object prototype
// may only be an Object or null", React debug decoding, absent from the
// production runtime). Reproduced without the fakes too (2611-DEV-803).
const TICKETING_SPECS = /ticketing-[a-z-]+\.spec\.ts/

// 2612-DEV-926: since every open event is ticketed, these authenticated specs
// open ticketed register and join pages too, and hit the same dev-runtime fault
// after the other authenticated specs. Own project, own run, own server.
const TICKETED_AUTH_SPECS = /(member-attend-auth|member-share-register-auth|event-cancelled-auth)\.spec\.ts/

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  // Locally, stop after 3. Once a run starts cascading it is almost always the
  // environment (a dead dev server, missing seed data), and grinding through
  // the remaining specs at 60s each buys nothing but a slower, more confusing
  // report — see e2e/server-watchdog-reporter.ts. CI keeps running everything:
  // there, the full picture is the point. (2608-DEV-722)
  maxFailures: process.env.CI ? 0 : 3,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list'], ['./e2e/server-watchdog-reporter.ts']],
  // Only the 'authenticated' project needs this; it no-ops when Clerk env
  // vars aren't configured (see e2e/global-setup.ts), so mobile-390/desktop
  // runs everywhere else (including preview-smoke.yml) are unaffected.
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    ...(bypassSecret && process.env.BASE_URL
      ? { storageState: './e2e/.vercel-bypass-state.json' }
      : {}),
  },
  projects: [
    {
      // 390px is this repo's mobile-first hard constraint.
      // browserName pinned: devices['iPhone 12'] defaults to webkit, but CI
      // (preview-smoke.yml) installs chromium only — keep local & CI identical.
      name: 'mobile-390',
      // profile-bento-auth.spec.ts excluded here too, same reason as
      // admin-auth/los-submission-auth: preview-smoke.yml runs this project
      // against a live Vercel Preview with no Clerk secrets configured, so
      // clerk.signIn() fails outright. Its 390px static-stack coverage runs
      // under 'authenticated' instead, with an explicit viewport override —
      // as does admin-mobile-auth.spec.ts, for the same reason.
      // payments-guest.spec.ts joined that list for exactly this failure: it
      // was collected here on its first CI run and died on "The Clerk Frontend
      // API URL is required to bypass bot protection".
      testIgnore: [AUTHENTICATED_SPECS, TICKETING_SPECS, TICKETED_AUTH_SPECS],
      use: {
        ...devices['iPhone 12'],
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
      },
    },
    {
      name: 'desktop',
      // profile-bento-auth.spec.ts excluded here too — it's Clerk-authenticated
      // and already covered at 1280px by the 'authenticated' project below;
      // running it a second time on 'desktop' would just duplicate the sign-in.
      // admin-mobile-auth.spec.ts is 390px-only and Clerk-authenticated, so it
      // has no business on a 1280px unauthenticated project either.
      testIgnore: [AUTHENTICATED_SPECS, TICKETING_SPECS, TICKETED_AUTH_SPECS],
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      // Authenticated coverage (issue #560) — requires local Supabase +
      // npm run e2e:seed-clerk. Never target a preview/prod-DB deployment.
      name: 'authenticated',
      testMatch: AUTHENTICATED_SPECS,
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'ticketed-auth',
      testMatch: TICKETED_AUTH_SPECS,
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'ticketing',
      testMatch: TICKETING_SPECS,
      use: { viewport: { width: 390, height: 844 } },
    },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : [{
        command: 'node e2e/fakes/server.mjs',
        url: `${FAKE_URL}/health`,
        reuseExistingServer: !process.env.CI,
      }, {
        // E2E_SERVER=production (CI): a production build and `next start`,
        // through scripts/e2e-server.js, which refuses to run on anything but a
        // local or DEV database. Otherwise the dev server.
        command: PRODUCTION_SERVER ? 'node scripts/e2e-server.js' : 'npm run dev',
        // Zoom, Resend and Stripe never see a test (2611-DEV-803).
        env: fakeEnv(),
        url: 'http://localhost:3400',
        reuseExistingServer: true,
        // 300s, not 120s (2608-DEV-722). Measured 2026-08-10: with no server
        // running, a cold Turbopack boot on this repo exceeded the 120s ceiling
        // and the whole run died with "Timed out waiting 120000ms from
        // config.webServer" after 2m06s — which is why starting `npm run dev`
        // by hand had become a required, undocumented step. A warm server is
        // still reused instantly (reuseExistingServer), so this costs nothing
        // on the common path; it only buys a cold start the time it needs.
        // A production server may build first: 900s.
        timeout: PRODUCTION_SERVER ? 900_000 : 300_000,
      }],
})
