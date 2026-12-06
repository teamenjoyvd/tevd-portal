# Backlog

Known issues not yet filed or fixed. When you pick one up, open a GitHub issue for it and delete the line here in the same PR.

## Security and data safety
- **DEV cron calls PROD edge functions** — filed as #768 (every notification and calendar cron hardcodes the PROD URL).
- **RPC service-role guards fail open on NULL.** About 16 migrations use `IF auth.role() <> 'service_role' AND NOT is_admin()`. With no JWT claims `auth.role()` is NULL, so the guard does not fire. Not reachable through PostgREST, but sweep them to `IS DISTINCT FROM` (as in `20260705000700_notification_rpcs.sql`).

## UI
- **#746** Radius Phase 2: `app/admin/**` still uses `rounded-full` / `rounded-lg` / `rounded-xl` instead of `rounded-control` / `rounded-container`.
- `app/(dashboard)/profile/components/StatusBadge.tsx:50` replaces `className` instead of merging it, so eight callers drop `inline-flex items-center`. Fix with `cn()`.
- Hand-rolled switches in `RemindersTab`, `ReminderTable` and `EmailSettingsPanel` should use `components/ui/switch.tsx`.

## Tooling and CI
- **Clerk FAPI flake.** Authenticated E2E can fail wholesale at `clerk.signIn()` with "FAPI request failed after 4 attempts". Re-run the same commit.
- `deno check` cannot run on the edge functions (`npm:openai` resolution via `jsr:@supabase/functions-js`), and `tsconfig.json` excludes `supabase/functions`, so the edge functions have no type gate.
- Moving the Supabase CLI from the 2.122.1 pin to v3 needs `db push --yes` and `--remote` in `.github/workflows/migrate-prod.yml`, in its own PR.
