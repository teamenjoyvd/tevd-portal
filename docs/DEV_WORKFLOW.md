# Development Workflow

The single source for the dev process: local loop → verification → PR → preview → merge. Replaces the four overlapping docs proposed in PR #544 (closed, superseded — see #545/#546/#547; all landed).

## Command reference

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with HMR at <http://localhost:3400> |
| `npm run verify` | Local mirror of CI: lint → check-types → test → build, visible output |
| `npm run verify:ci` | Every required CI check, run before marking a PR ready: the pre-push checks, then the build with CI's placeholder env (never your hosted credentials) and, when `supabase/` changed and Docker runs, the migration replay. Prints a PASS / FAIL / NOT RUN summary (`scripts/local-gate.js`) |
| `npm run pr` | Ship a committed branch: overlap check → `verify:ci` → a draft PR marked ready → push → PR opened ready for review → wait (up to 5 min) for a CI run whose jobs actually run on the head → auto-merge (squash) on green. `-- --watch` follows the checks; `-- --no-merge` skips auto-merge; `-- --body-file <path>` sets the PR body. Only an open PR counts as the branch's PR (`scripts/pr.js`) |
| `npm run check:env` | Validates env vars against `.env.example`'s required list; classifies the Supabase target as LOCAL/DEV/PROD/unrecognised **twice** — once for the dev/seed path (`next dev`, `seed-*.js`, Playwright) and once for production mode (`next build`, `next start`), which skip `.env.development.local` and can land on a different project |
| `npm run test:mobile` | Playwright smoke at 390×844 against the local dev server |
| `npm run test:e2e` | Full Playwright smoke (all projects) |
| `npm run e2e:seed-clerk` | Seeds two Clerk test-instance users (member, admin) + matching local `profiles` rows — see "Authenticated E2E (Clerk)" below |
| `npm run test:e2e:auth` | Authenticated Playwright coverage of `/admin/*` role gates — requires `e2e:seed-clerk` first |
| `npm run env:worktree` | Copies the main checkout's `.env.local` and `.env.development.local` into the current git worktree |
| `npm run test` | Vitest unit tests |
| `npm run lint` / `npm run check-types` | ESLint / `tsc --noEmit` |

## macOS setup: fresh machine to green E2E

Run in order, once per machine. Every step ends in a check; don't move on until it passes. Nothing here writes to production, and only step 7 writes to the shared DEV database.

**1. Toolchain.** CI runs Node 22. Node 24 ships npm 11, which validates the lockfile more strictly than CI's npm 10 and can fail `npm ci` on a lockfile CI accepts (#783), so match CI.

```bash
xcode-select --install          # skip if already installed
brew install node@22 gh
echo 'export PATH="/opt/homebrew/opt/node@22/bin:$HOME/.local/bin:$PATH"' >> ~/.zshenv
exec zsh
```

Using a version manager (mise, nvm, fnm)? It sits ahead of Homebrew on `PATH`, so install 22 there and skip the `node@22` part of the `brew` line: for mise, `mise use -g node@22`. The pinned version lives in `.nvmrc`, which CI reads too, and the pre-push gate (step 6) refuses any other major.

Check: `node -v` prints `v22.x`, and `npm -v` prints `10.x`.

**2. Repo.**

```bash
gh auth login                   # GitHub.com, HTTPS, browser
gh repo clone teamenjoyvd/tevd-portal ~/Code/tevd-portal
cd ~/Code/tevd-portal
npm ci
```

Check: `npm ci` exits 0.

**3. Supabase CLI, pinned to CI's version.** The three workflows pin `3.4.0` (#781, 2612-DEV-1014). Homebrew installs whatever is latest, so use a shim that runs the pinned version. It's a script on `PATH` rather than a shell alias, so non-interactive shells (agent sessions, scripts) find it too.

```bash
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec npx -y supabase@3.4.0 "$@"\n' > ~/.local/bin/supabase
chmod +x ~/.local/bin/supabase
supabase login                  # browser sign-in; the CLI stores the access token locally
supabase link --project-ref iymwxdewcpvpjgzewtzk
```

`link` asks for the DEV database password, which you'll find in Supabase under Project Settings → Database. Only ever link the DEV project (`iymwxdewcpvpjgzewtzk`). Production migrations go through `migrate-prod.yml` and nothing else.

Check: `supabase --version` prints `3.4.0`, and `supabase migration list --remote` (v3 reads the local stack without `--remote`) shows matching `local` and `remote` columns on every row. The check only reads; it applies nothing.

**4. Env files.** Two gitignored files in the repo root; precedence is explained in `.env.example`.

`.env.local`: Clerk keys from the Clerk **development** instance (`pk_test_…` / `sk_test_…`) plus local-only values. Don't put hosted Supabase keys here: on other machines this file holds production ones, and `.env.development.local` (below) is what `next dev` should resolve.

```bash
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
ICAL_TOKEN_SECRET=<output of: openssl rand -hex 32>
NEXT_PUBLIC_APP_URL=http://localhost:3400
```

`.env.development.local`: the DEV Supabase project. Get the two keys with `supabase projects api-keys --remote=iymwxdewcpvpjgzewtzk`.

```bash
NEXT_PUBLIC_SUPABASE_URL=https://iymwxdewcpvpjgzewtzk.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon>
SUPABASE_SERVICE_ROLE_KEY=<service_role>
```

Then `chmod 600 .env.local .env.development.local`.

Check: `npm run check:env` passes, and its dev/seed line reports **DEV**. The production-mode line may report something else; that one only covers `next build`/`next start`.

**5. Run it.** `npm run dev`, then open <http://localhost:3400> and sign in with your Clerk dev-instance account.

Check: the home page renders signed in, with no `supabaseUrl is required` error in the terminal.

**6. Local gate.** The SessionStart hook sets `core.hooksPath` for every Claude Code session; outside one, set it once by hand. CI skips draft PRs, so a draft is checked on this machine only.

```bash
git config core.hooksPath .githooks   # once per clone; every worktree shares it
npm run verify:ci
```

Check: every line of the `verify:ci` summary says PASS. From now on each `git push` runs the fast half (Node version, colour tokens, lint, type check, unit tests, attribution, migration order; about 20 seconds). `verify:ci` adds the build with CI's placeholder env and, when `supabase/` changed, the migration replay on a local Docker stack. Without Docker that line says NOT RUN and CI's required replay job stays the gate.

**7. E2E.** Playwright starts `npm run dev` itself, or reuses one that's already running. A cold first boot can take a few minutes. `E2E_SERVER=production` runs the specs on a production build and `next start` instead, as CI does (`scripts/e2e-server.js`; it builds only when the tree changed and refuses any database but local or DEV). Use it when the dev server starts failing ticketed pages part-way through a run.

```bash
npx playwright install chromium
npm run test:mobile             # 390px smoke, public routes, no writes
npm run e2e:seed-clerk          # Clerk test users + fixtures in the SHARED DEV DB (idempotent)
npm run test:e2e:auth           # authenticated role-gate and flow specs
```

Check: all three Playwright runs report 0 failed. Skipped specs name the fixture they're missing; see "Authenticated E2E (Clerk)" below.

**8. Worktrees.** Agent sessions run in `.claude/worktrees/*`, which don't inherit the env files or `node_modules`. The SessionStart hook (`scripts/claude-hooks/session-start.js`) copies the env files and runs `npm ci` on a session's first start; by hand: `npm run env:worktree`, `npm ci`.

## Hosted dev database

Local dev runs against the **hosted Supabase dev project** `iymwxdewcpvpjgzewtzk` (`tevd-portal-dev`, the default link in `supabase/config.toml`) — [#563](https://github.com/teamenjoyvd/tevd-portal/issues/563) replaced the local Docker stack ([#547](https://github.com/teamenjoyvd/tevd-portal/issues/547)) because it outgrew what a laptop-class dev box can comfortably run (several GB of container images, `npm ci` alone took 30-40 min with Docker Desktop competing for resources). Everything except the database stays local: the Next dev server, tests, tooling.

**One-time setup**

1. Supabase CLI pinned to CI's `3.4.0` (macOS: "macOS setup" step 3 above; Windows: `npx -y supabase@3.4.0 <command>`), logged in (`supabase login`) with access to the `tevd-portal-dev` project.
2. Create `.env.development.local` in the repo root (gitignored; loaded by `next dev` with **higher priority than `.env.local`**, so Clerk values stay inherited):

   ```bash
   NEXT_PUBLIC_SUPABASE_URL=https://iymwxdewcpvpjgzewtzk.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key from `supabase projects api-keys --remote=iymwxdewcpvpjgzewtzk`>
   SUPABASE_SERVICE_ROLE_KEY=<service_role key from the same command>
   ```

   These are **real credentials** for a shared project — gitignored, never committed, never client-exposed. Unlike the old local demo JWTs, treat them like any other secret.
3. Schema should already be current (any agent session keeps it in sync via `supabase link --project-ref iymwxdewcpvpjgzewtzk` + `supabase db push --remote --yes`). To verify: `supabase migration list --remote` — every row's `local` and `remote` columns should match.
4. Seed data (4 role profiles, a sample trip, the 7 storage buckets) should already be present — check via Studio or a quick `select count(*) from profiles;`. If genuinely empty, apply `supabase/seed.sql` by hand (it's idempotent, guarded with `ON CONFLICT`/`WHERE NOT EXISTS`).

**Day to day**

- No `supabase start`/`stop` — the DEV project is always up.
- Studio: <https://supabase.com/dashboard/project/iymwxdewcpvpjgzewtzk> to inspect data.
- Mutations, form submits, and normal test data are fine — but this is a **shared, mutable DB**: every machine and every agent session hits the same rows, unlike the old per-machine disposable local stack. Don't assume a clean slate; don't rely on data another session added still being there.
- `supabase db reset --linked` wipes and replays the whole dev project (schema + seed) — acceptable here, **never** for prod. Known gotcha applying migrations to a fresh Supabase Cloud project: see `docs/ai/GOTCHAS.md` (`supabase db push`/`reset --linked` row) — a `SET SESSION ROLE` mid-session doesn't pick up that role's configured `search_path`, so `uuid_generate_v4()` calls can fail until `ALTER DATABASE postgres SET search_path TO "$user", public, extensions;` is run once per project.
- Auth is still real Clerk (`.env.local` dev-instance keys); server DB access is `createServiceClient()` per ADR-002/ADR-011, so Supabase-side auth config is inert.
- `npm run e2e:seed-clerk` works against the DEV project (or a local instance) — its safety guard accepts both, see "Authenticated E2E (Clerk)" below.

**Local stack decommission** (optional, reclaims disk): `supabase stop` to tear down the Docker containers, then `docker system prune -a --volumes` to reclaim images/volumes — **destructive to all unused Docker data on the machine**, run it yourself, don't script it into anything automated.

**Prod credentials** serve only explicitly prod-targeted work (deploys, prod data checks). Vercel **preview deployments hit the DEV project** since 2026-07-16 (Pre-Production-scoped env vars in the Vercel dashboard hold the `iymwxdewcpvpjgzewtzk` URL + keys); preview writes land in the shared DEV DB. Only the Production environment carries prod credentials.

## Authenticated E2E (Clerk)

Covers the authenticated pass-through path (`proxy.ts` + role gates in `lib/supabase/guards.ts`) that the navigation-only `mobile-smoke.spec.ts` can't reach (see [#560](https://github.com/teamenjoyvd/tevd-portal/issues/560)). Runs against the hosted **DEV** project by default (or a local instance) — never Preview/prod. `scripts/seed-clerk-test-users.js` only accepts `NEXT_PUBLIC_SUPABASE_URL` pointing at `127.0.0.1`/`localhost` or the DEV project ref (`iymwxdewcpvpjgzewtzk`); it refuses everything else, including prod.

1. `.env.development.local` pointed at the hosted DEV project (the day-to-day default per this doc's "Hosted dev database" section above) — no separate setup needed.
2. `npm run e2e:seed-clerk` — idempotently creates two Clerk test-instance users (`E2E_CLERK_MEMBER_EMAIL`/`E2E_CLERK_ADMIN_EMAIL`, default `e2e-{member,admin}-tevd-portal@example.com`) via `@clerk/backend` and upserts matching `profiles` rows. It also seeds the on-behalf fixture `e2e/payments-on-behalf.spec.ts` needs to run rather than self-skip: a downline profile (`clerk_id = seed_e2e_downline_tevd_portal`, `abo_number` from `E2E_CLERK_DOWNLINE_ABO`, default `E2E-DOWNLINE-0001`) with a `tree_nodes` row under the member, and one active `payable_items` row titled **E2E Test Fee**. These land in the **shared** DEV database like any other write from this workflow — synthetic and easy to spot, but not private to your session, and the payable item *is* visible to everyone else's payment drawer on DEV. The member's own tree node is only planted when it has none, so re-running never reparents an existing LOS position.
3. `npm run test:e2e:auth` — signs in as each user via `@clerk/testing`'s ticket-strategy `clerk.signIn({ emailAddress })` (no password ever generated or stored) and asserts the role-gate baseline: non-admin redirected off `/admin/*` + `403` from `/api/admin/*`; admin gets `200` on both.

CI (`e2e-authenticated` job in `ci.yml`) does the same against a fresh local Supabase stack, using the `CLERK_SECRET_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` repo secrets (the local dev-instance keys). Since 2612-DEV-1028 its three Playwright runs use a production build (`E2E_SERVER=production`), built once by the first run, not `next dev`. The job **fails** when either is missing: PRs auto-merge on green, so a skipped E2E run must never count as one.

## The local loop

1. `npm run dev` — keep it running; Turbopack HMR picks up edits.
2. Check your work in the browser:
   - **390px first**: devtools → device toolbar → 390 width (hard constraint: every new UI surface must render correctly at 390px), then desktop.
   - Dark mode toggle if the surface has themed styles.
3. `git push` runs the fast gate itself (`.githooks/pre-push`, enabled in "macOS setup" step 6). `npm run pr` runs the full `verify:ci` before it pushes. It mirrors CI's required checks with CI's placeholder env, so green here means green there apart from what only GitHub has (secrets, a clean runner).
4. Optionally `npm run test:mobile` when you touched layout.

## Branch → PR → merge → Done

Nothing in this flow waits on a person. Every step is a check a script or workflow runs.

1. Every change starts from a GitHub issue. ID format `[YYMM]-DEV-[GH#]` — the issue number is canonical (see [AGENTS.md](../AGENTS.md#issues-branches-ids)).
2. Branch `dev/[YYMM]-DEV-[GH#]` off `origin/main`, without tracking it (`git branch --unset-upstream`). **Never push to `main` directly.**
3. Check for overlap before cutting the branch: open PRs, remote `dev/*` branches and worktrees (see [AGENTS.md](../AGENTS.md#pr-flow) "PR flow"). `npm run pr` repeats the open-PR part before it pushes.
4. Commit prefix and PR title: `[YYMM]-DEV-[GH#] description`.
5. `npm run pr` → overlap check, `verify:ci`, a draft PR marked ready *before* the push, push, PR opened ready for review with `Closes #N`, then auto-merge (squash) on once a CI run on the head is running real jobs. CI skips every job on a draft and a skip passes a required check, so a draft-time run must never be what auto-merge sees (#809). Then automatically:
   - **GitHub Actions** run every job in [ci.yml](../.github/workflows/ci.yml), `migrations-check.yml` and `attribution.yml` on each push.
   - **Vercel** builds the preview (~2 min) and comments the URL; **preview-smoke** then runs the 390px smoke against it (navigation over the public routes plus `e2e/library-guide.spec.ts`; the job seeds its guide in DEV first and the spec fails, not skips, if it is still missing).
   - **CodeRabbit**, when it reviews, is advisory; fixes go in one batched push (see [AGENTS.md](../AGENTS.md#pr-flow)).
6. **Merge:** GitHub merges the PR once every required check in the `protect-main` ruleset passes: Lint, Type Check, Colour Tokens, Test, Build, Security Audit, Authenticated E2E (Clerk), Replay migrations from scratch, No AI Attribution, and 390px smoke vs preview. To hold a PR, turn auto-merge off (`gh pr merge --disable-auto`).
   **PR refresh** (`pr-refresh.yml`, `scripts/pr-refresh.js`): after every push to `main` and on PR events, it walks the open auto-merge PRs oldest first, skips any with a failing check, merges `main` into the first one that is behind, and stops at the first one that is up to date (its checks are running or it is about to merge, and that merge starts the next refresh). A PR that conflicts gets one comment and is passed over. It pushes with the `PR_UPDATE_TOKEN` secret because a push made with `GITHUB_TOKEN` starts no workflows. The `PR refresh token` job on every PR fails when the token is missing, expired or cannot push. `npm run pr` merges any such remote commits into the local branch before pushing.
7. **After merge**, on `main`:
   - [migrate-prod.yml](../.github/workflows/migrate-prod.yml) (when migrations changed): replay from scratch → apply to DEV → prove the DEV ledger holds every migration (`scripts/check-migration-ledger.js`) → apply to PROD → prove the PROD ledger. Each job needs the one before, on the same commit, so a migration that fails anywhere never reaches PROD.
   - Vercel deploys production; **production-smoke** (in `preview-smoke.yml`) runs the read-only public-route smoke against `https://www.teamenjoyvd.com`.
   - `Closes #N` closes the issue.
8. **Done** = those runs are green. A red run is the next task. `npm run clean:weekly -- --apply` removes merged worktrees (clean, nothing committed after the merge) and their branches.

**One-time repo settings** this flow relies on: `allow_auto_merge` on; `delete_branch_on_merge` on; the `Production` environment keeps its `main` branch policy and secrets but has no required reviewers; the `protect-main` ruleset lists the required checks in step 6. `PR_UPDATE_TOKEN`: a fine-grained personal access token for this repo only, Contents and Pull requests read and write, stored as an Actions secret; renew it before it expires (the `PR refresh token` check goes red when it has).

## Git worktrees

Agent sessions run in worktrees under `.claude/worktrees/`. Two things make them work:

- `next.config.ts` sets `turbopack.root` so the dev server resolves the worktree as project root.
- `.env.local` and `.env.development.local` are not inherited by worktrees — run `npm run env:worktree` once per worktree to copy both from the main checkout.

Worktrees, branches, and scratch files accumulate fast — run the weekly hygiene pass (`npm run clean:weekly`, see `docs/WEEKLY_CLEANUP.md`).

## Database

- Migrations live in `supabase/migrations/`. **DEV**: applied from agent/CLI sessions via `supabase db push` (CLI is the single `schema_migrations` ledger writer — MCP `apply_migration` on DEV must be reconciled with `supabase migration repair --status applied` before the next push). **PR**: `migrations-check.yml` replays all migrations from scratch on a disposable local Supabase whenever `supabase/**` changes, after checking that every migration the PR adds is dated after main's newest (`npm run check:migration-order`; also in the pre-push gate). A branch that waited while another merged a later migration must re-date its own: the check prints the `git mv` and, if the old version is already on DEV, the ledger repair (`docs/ai/GOTCHAS.md` "Migration order"). **Main → DEV → Prod**: on merge to `main`, `migrate-prod.yml` replays every migration from scratch, applies to DEV, proves the DEV ledger, then applies to PROD — no approval click; it skips when the merge touched no migration. A branch whose preview needs its migration may `supabase db push` it to DEV first; the workflow then finds it already there. Never apply prod DDL by hand or via MCP (#570; first gated run requires the ledger audit in `docs/runbooks/PROD_MIGRATION_LEDGER_REPAIR.md`).
- **Expand/contract (hard constraint)**: migrations merged with code must be backward-compatible with the currently deployed code; destructive changes (drops/renames) ship in a later PR after no code references the old shape. Vercel deploys on merge while the migration awaits approval, so both orderings must be safe.
- Refs: dev `iymwxdewcpvpjgzewtzk` (`tevd-portal-dev`, the default link in `supabase/config.toml`, also the day-to-day local dev target per #563), prod `ynykjpnetfwqzdnsgkkg`. Never link/push prod from a dev machine without an explicit ticket.
- Local Supabase stack (Docker, #547): superseded by the hosted DEV project (#563) for all local dev, including the authenticated E2E suite — see "Authenticated E2E (Clerk)" above. Keep the local stack option only if you specifically need per-machine data isolation.
- **preview-smoke fixture**: the guest flow needs one published, guest-visible guide (`slug=e2e-smoke-guide`) in DEV. `preview-smoke.yml` seeds it (`npm run seed:smoke-guide`, with the DEV-scoped secrets) before every preview run, so a DEV reload from prod heals itself on the next PR (2607-DEV-584). In that job `SMOKE_FIXTURES_SEEDED=1` makes a missing guide fail the spec. Locally, against an unseeded DB, the spec skips with a pointer; seed it with `npm run seed:smoke-guide` (the script refuses any non-DEV/local target).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `npm ci` fails with `EBADPLATFORM` on Windows | Fixed by #546 (Linux native binaries moved to `optionalDependencies`). On an older checkout: `npm ci --force`. |
| `supabaseUrl is required` on `npm run dev` | `.env.local` (and/or `.env.development.local`) missing (fresh clone or worktree). `npm run check:env` to diagnose; in a worktree, `npm run env:worktree`. |
| Build passes locally, fails on Vercel | Run `npm run build` locally (same command CI/Vercel run); check the Vercel build log linked in the PR. CI builds with placeholder env — code that requires real env at *build time* will differ. |
| Type errors in IDE but `npm run test` passes | Vitest and `tsc` use different configs — run `npm run check-types`. |
| Mobile layout broken | Devtools at 390px width; `npm run test:mobile` catches horizontal overflow on smoke-covered routes. |
