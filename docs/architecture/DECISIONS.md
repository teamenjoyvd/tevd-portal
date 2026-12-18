# DECISIONS.md — Architecture Decision Records
> tevd-portal · Last updated: 2026-11-24
> Format: Context | Decision | Consequences (Benefits / Risks / Mitigations)
> Records are never deleted. Superseded records are marked and linked to their replacement.

---

## Index

| ID | Decision | Date | Status |
|----|----------|------|--------|
| ADR-001 | ltree for LOS hierarchy over recursive CTEs | 2026-03 | Active |
| ADR-002 | Service role for all server DB access (no JWT client) | 2026-03 | Active |
| ADR-003 | Mapbox as CDN-only integration (no npm) | 2026-03 | Superseded 2026-08 |
| ADR-004 | Dual-approval payment model (no payment processor) | 2026-03 | Amended by ADR-019 |
| ADR-005 | Clerk as identity provider with manual Supabase metadata sync | 2026-03 | Active |
| ADR-006 | proxy.ts as the sole middleware file (never middleware.ts) | 2026-03 | Active |
| ADR-007 | Unified payments table (single table, entity check constraint) | 2026-03 | Active |
| ADR-008 | Strict TranslationKey union over i18n library | 2026-03 | Active |
| ADR-009 | Dual-layout pattern (two complete layouts, not responsive) | 2026-03 | Amended 2026-07-06 |
| ADR-010 | 12-column CSS grid for BentoGrid (not a component library) | 2026-03 | Active |
| ADR-011 | RLS as defence-in-depth layer; canonical policy pattern uses Clerk JWT helper functions | 2026-03 | Active |
| ADR-012 | Feature-based folder structure: co-locate route-scoped components | 2026-03 | Active |
| ADR-013 | shadcn/ui as the mandatory primitive library for interactive components | 2026-03 | Active |
| ADR-014 | Cookie-based transport for UI preference synchronisation | 2026-03-28 | Active |
| ADR-015 | Autonomous Tile Pattern for profile section components | 2026-04-06 | Active |
| ADR-016 | ABO co-ownership: primary/secondary profile model over abo_partnerships table | 2026-05-08 | Active |
| ADR-017 | Zoom webinar registrants for online event access | 2026-11-24 | Amended 2026-11-29 |
| ADR-018 | Scheduled jobs as secret-guarded routes | 2026-11-24 | Active |
| ADR-019 | Stripe Checkout for event tickets | 2026-11-24 | Amended 2026-11-29 |
| ADR-020 | A linked webinar is priced at €5 on link | 2026-11-29 | Active |
| ADR-021 | Member notification preferences are enforced where rows are written | 2026-11-30 | Active |
| ADR-022 | One registration model and the invite journey | 2026-11-30 | Accepted, not yet built |
| ADR-023 | Zoom is the source for webinar events | 2026-12-01 | Accepted, built in steps |
| ADR-024 | /bp, the permanent Business Preview link | 2026-12-07 | Accepted, being built |

---

## ADR-001 — ltree for LOS Hierarchy

**Date:** 2026-03
**Status:** Active

### Context
The organisation has a multi-level downline (LOS — Line of Sponsorship) where each member has exactly one upline. The system needs to support: displaying a member's full downline, scoping notifications to ancestors/descendants, and importing/reconciling LOS data from an external source. The depth can be 10+ levels. Both reads and writes to the tree are frequent.

### Decision
Use PostgreSQL's `ltree` extension, storing each node's full ancestor path as a materialized label chain in `tree_nodes.path` (e.g., `100001.100045.p_abc123`). GiST index on the path column.

### Why not recursive CTEs
Recursive CTEs compute the tree at query time. For a subtree query at depth 5 with 500 descendants, this means 500+ recursive steps per query. ltree with a GiST index reduces the same query to a single index scan using the `<@` (is descendant of) operator. The read performance difference is an order of magnitude at the scale expected.

### Consequences

**Benefits:**
- Subtree queries are O(log n) with the GiST index regardless of depth
- Ancestor queries (`@>`) are equally fast
- Path is human-readable and directly maps to ABO number chains
- pg_cron digest and notification fan-out both use ltree operators efficiently

**Risks:**
- Renaming a node (ABO assignment to a previously no-ABO node) requires `rebuild_tree_paths` to cascade the rename to all descendants — this is a write-heavy operation proportional to subtree size
- ltree labels have character restrictions — ABO numbers and `p_<uuid>` labels must be sanitised before insertion
- LOS import always wins for positioning, which can conflict with manually-placed nodes if reconciliation is not run

**Mitigations:**
- `rebuild_tree_paths` is called server-side, not triggered by the user directly
- ABO label sanitisation is handled in the import pipeline
- Reconciliation panel in `/admin/data-center` exists for exactly this conflict case

---

## ADR-002 — Service Role for All Server DB Access

**Date:** 2026-03
**Status:** Active

### Context
Supabase supports two access patterns from Next.js: (1) service role key — bypasses RLS entirely, full access; (2) JWT client — passes the user's Clerk JWT, RLS policies evaluate it. Both are viable.

### Decision
All server-side database access uses `createServiceClient()` (service role). The anon key and JWT client are never used on the server. Access control is enforced in route handlers by checking `userId` from `await auth()` and the user's `role` from their profile, not by RLS policy evaluation on the server.

### Why not the JWT client
The Clerk JWT contains a `user_role` claim that Supabase RLS policies can read. However, making this work requires configuring a Clerk JWT template in Supabase, keeping the JWT secret in sync, and writing RLS policies that accurately mirror every business rule. Any mismatch between policy and application intent is a silent security gap — there is no type-safety or test coverage for RLS policy logic. The service role approach makes access logic explicit and testable in TypeScript.

### Consequences

**Benefits:**
- Access control logic lives in TypeScript route handlers — readable, type-safe, testable
- No JWT template configuration required in either Clerk or Supabase
- No risk of RLS policy drift silently opening or closing access
- Simpler local development — no JWT plumbing required

**Risks:**
- Service role bypasses RLS entirely — a bug in a route handler can expose or mutate any data
- RLS policies still exist on tables but are not the primary enforcement mechanism for server routes

**Mitigations:**
- Every protected route explicitly calls `await auth()` and returns 401 if `userId` is null — enforced by convention and code review
- RLS policies exist as a defence-in-depth layer, protecting against hypothetical direct DB access or future anon client usage
- This decision is explicitly documented in CLAUDE.md as a hard constraint: "Do NOT introduce a Clerk JWT Supabase client without a ticket explicitly scoping it"

---

## ADR-003 — Mapbox as CDN-Only Integration

**Date:** 2026-03
**Status:** Superseded 2026-08 — Mapbox removed entirely.

### Superseded by
Mapbox GL JS constructs its renderer synchronously, and `new mapboxgl.Map()`
throws `Failed to initialize WebGL` where no GPU context is available (privacy
browsers with fingerprinting protection, GPU blocklists, low-power mobile
contexts). In `LocationTile` that call sat inside a `useEffect`, so the throw
unwound to `app/(dashboard)/error.tsx` and one decorative tile blanked the whole
home page in production.

The "degrades gracefully" mitigation below was never true: nothing caught the
constructor. The tile was decorative anyway (non-interactive, fixed zoom), so
the integration was dropped rather than guarded — `components/ui/expand-map.tsx`
draws the card in SVG. No CDN script, no token, no renderer to fail. The
`NEXT_PUBLIC_MAPBOX_TOKEN` env var is retired.

The record below is kept as written.

### Context
The application needs interactive maps on `/about` and `/profile`. Mapbox GL JS is the chosen library. It can be installed via npm or loaded via CDN script tag.

### Decision
Mapbox GL JS is loaded exclusively via CDN script tag. It is never installed as an npm package.

### Why not npm
Mapbox GL JS is a large bundle (~900KB minified). Adding it to the npm dependency graph means it is included in the Next.js bundle analysis, subject to tree-shaking failures, and increases cold-start time for server components that don't need it. The CDN approach loads it only on pages that render a map tile, in parallel with the page, and is cached aggressively by the browser.

### Consequences

**Benefits:**
- Zero impact on Next.js bundle size
- CDN caching means repeat visitors pay no load cost
- No npm version lock — CDN version can be pinned independently
- Simpler import model: `window.mapboxgl` is available after script load, no module resolution required

**Risks:**
- External CDN dependency — if Mapbox CDN is unavailable, map tiles fail
- Version must be managed manually (currently v2.15.0)
- A dupe-guard is required to prevent double-initialisation on React hot reload

**Mitigations:**
- Map tiles are non-critical UI — their failure degrades gracefully (tile container renders empty)
- Dupe-guard pattern is implemented in `AboutMapTile.tsx` and documented in CLAUDE.md gotchas
- Version is pinned in the script URL, not floating

---

## ADR-004 — Dual-Approval Payment Model (No Payment Processor)

**Date:** 2026-03
**Status:** Active

### Context
Members pay for trips and merchandise via cash or bank transfer — no credit card processing. The system needs to track payment claims from both sides: members claiming they paid, and admins confirming receipt.

### Decision
All payments are manual records in the unified `payments` table with two independent status columns: `admin_status` and `member_status`. A payment is "green" (fully confirmed) only when both are `approved`. No payment processor is integrated.

### Submission paths
- **Member-submitted:** Member creates record with proof (`logged_by_admin = NULL`, `member_status = 'approved'`, `admin_status = 'pending'`). Admin must approve.
- **Admin-logged:** Admin creates record on behalf of a member (`logged_by_admin = admin_profile_id`, `admin_status = 'approved'`, `member_status = 'pending'`). Member must confirm.

### Consequences

**Benefits:**
- Accurately models the real-world process — both parties must agree on a payment
- No third-party payment processor dependency, PCI scope, or webhook complexity
- Admin can log historical payments and members can dispute

**Risks:**
- No automated reconciliation — admin must manually verify bank transfers
- Dual-approval adds UI complexity (members see pending admin-logged items, admins see pending member submissions)
- If a payment processor is added in future, this model will need a third status path or a new table

**Mitigations:**
- Admin operations page (`/admin/operations?tab=payments`) surfaces pending member submissions at the top for easy review
- The entity check constraint (`num_nonnulls(trip_id, payable_item_id) = 1`) is DB-enforced, preventing orphaned payment records
- FK ambiguity on `payments → profiles` (two FKs) is documented as a hard gotcha in CLAUDE.md

---

## ADR-005 — Clerk as Identity Provider with Manual Metadata Sync

**Date:** 2026-03
**Status:** Active

### Context
The application needs authentication, session management, and a way to communicate role information to Supabase RLS policies via JWT. Options considered: Supabase Auth, Clerk, Auth.js.

### Decision
Clerk is the identity provider. User roles are stored in Clerk `publicMetadata.role` in addition to `profiles.role` in Supabase. The two must be kept in sync manually on every role change. The Clerk JWT carries the role, making it available to Supabase RLS policies without a separate lookup.

### Why Clerk over Supabase Auth
Supabase Auth is tightly coupled to the Supabase JWT secret. Clerk provides a more complete hosted auth solution (social login, MFA, user management UI, webhook emission) without requiring Supabase's auth infrastructure. The tradeoff is the manual sync requirement.

### Consequences

**Benefits:**
- Clerk provides a full-featured hosted auth UI (sign-in, sign-up, MFA)
- `publicMetadata.role` in the JWT means RLS policies can read role without a profile lookup
- Clerk webhook (`user.created`) drives profile creation — no dual-write on sign-up

**Risks:**
- Role sync is manual and can drift — if `clerk.users.updateUserMetadata` fails after the Supabase write, the JWT carries a stale role until the user re-logs in
- Pre-fix cohort (users promoted before commit 4b2d69c) has stale Clerk metadata permanently until re-login

**Mitigations:**
- Every role promotion route explicitly calls both writes — enforced by CLAUDE.md hard constraint and documented in gotchas
- The three affected routes are named explicitly: `/api/admin/verify`, `/api/admin/members/verify/[id]`, `/api/admin/members/[id]` PATCH
- Re-login forces a fresh JWT, resolving stale metadata for any affected user

---

## ADR-006 — proxy.ts as the Sole Middleware File

**Date:** 2026-03
**Status:** Active

### Context
Next.js middleware runs on every request and is the correct place to enforce Clerk authentication at the edge. Next.js looks for `middleware.ts` by default.

### Decision
The middleware file is named `proxy.ts`, not `middleware.ts`. Creating a `middleware.ts` file is a hard constraint violation. (Correction 2026-07-06: no `next.config.ts` setting exists or is needed — Next.js 16 resolves root `proxy.ts` natively, having renamed the `middleware.ts` convention to `proxy.ts`.)

### Why not middleware.ts
During early development, a naming conflict or accidental creation of `middleware.ts` alongside `proxy.ts` caused two middleware files to run simultaneously, producing unpredictable auth behaviour. Renaming to `proxy.ts` makes the unconventional choice explicit and prevents accidental recreation.

### Consequences

**Benefits:**
- Eliminates the risk of a second middleware file silently overriding or conflicting with Clerk auth
- The unconventional name is a forcing function — any developer who tries to add `middleware.ts` will notice the project already has middleware

**Risks:**
- Non-standard — developers unfamiliar with the codebase will not find middleware in the expected location
- Next.js documentation and tooling assume `middleware.ts`

**Mitigations:**
- Documented as the first hard constraint in CLAUDE.md
- Next.js 16 resolves root `proxy.ts` natively; no `next.config.ts` configuration exists (corrected 2026-07-06)

---

## ADR-007 — Unified Payments Table with Entity Check Constraint

**Date:** 2026-03
**Status:** Active

### Context
Initially the system had a separate `trip_payments` table for trip-related payments. When merchandise payments (payable items) were introduced, a second payments table was considered. Instead, both were unified.

### Decision
A single `payments` table handles all payment types. The entity type (trip vs. payable item) is determined by which FK column is non-null. A DB-level check constraint enforces that exactly one is non-null: `CHECK (num_nonnulls(trip_id, payable_item_id) = 1)`.

### Consequences

**Benefits:**
- Single query surface for all payment reporting and admin review
- Dual-approval logic, RLS policies, and audit trail apply uniformly to all payment types
- Adding a third entity type (e.g., event tickets) requires only a new FK column and constraint update, not a new table

**Risks:**
- PostgREST join ambiguity — `payments` has two FKs to `profiles` (`profile_id` + `logged_by_admin`). Any PostgREST `.select()` that joins profiles must use the FK hint `profiles!profile_id(...)` or the query returns 500
- The entity constraint means API routes must be careful not to pass both IDs or neither

**Mitigations:**
- FK ambiguity is documented as a hard gotcha in CLAUDE.md
- API routes validate the entity input before inserting
- `trip_payments` table was dropped in migration `v1.9.3` — there is no fallback to the old table

---

## ADR-008 — Strict TranslationKey Union over i18n Library

**Date:** 2026-03
**Status:** Active

### Context
The application displays UI text in two locales (English, Bulgarian). Options: a full i18n library (next-intl, react-i18next), a loose key-value map, or a strict TypeScript union type over a flat translations object.

### Decision
`lib/i18n/translations.ts` exports a flat object. `TranslationKey = keyof typeof translations` is a strict union. The `t()` helper accepts only `TranslationKey`. Any call to `t()` with an unknown key is a compile-time error. Navigation labels use a separate inline `{ en, bg }` system in `lib/nav.ts` and are not routed through `t()`.

### Why not a library
next-intl and react-i18next both require: a provider wrapping the app, locale detection/routing config, message file loading, and a runtime `useTranslations()` hook. For two locales and a controlled vocabulary, this is configuration overhead with no material benefit. The strict union provides the same compile-time safety (unknown keys break the build) with zero runtime config.

### Consequences

**Benefits:**
- Unknown translation keys break the build — no silent missing-text bugs in production
- Zero library dependency, zero provider config, zero locale routing
- Adding a translation requires one line in `translations.ts` — immediately type-safe

**Risks:**
- Adding a third locale (e.g., Slovak) requires updating every translation key — no fallback chain
- Nav labels use a separate system, so the translation surface is split across two files

**Mitigations:**
- The split is explicit and documented here. Nav labels in `lib/nav.ts`, UI strings in `translations.ts`.
- If a third locale is needed, this ADR is the decision point for whether to migrate to a library.

---

## ADR-009 — Dual-Layout Pattern (Two Complete Layouts, Not Responsive)

**Date:** 2026-03
**Status:** Amended 2026-07-06 — the quantitative Layout Decision Rules (CLAUDE.md `## Project` Hard Constraints) now govern when a dual layout applies: default is a single responsive layout; use the canonical dual-layout pattern only when one of the four listed triggers applies.

### Context
Pages need to render correctly on both desktop (1024px+) and mobile (390px+). Options: a single responsive layout using breakpoint utilities, or two separate complete layout trees with `hidden md:block` / `md:hidden`.

### Decision
Use two separate complete layout trees only for the four documented triggers; otherwise prefer a single responsive layout. Canonical reference: `app/(dashboard)/about/page.tsx`.

### Why not a single responsive layout
Desktop and mobile UX contracts for this application are fundamentally different: navigation pattern (persistent header nav vs. hamburger), content density (multi-column bento grid vs. stacked single column), and component behaviour (popovers vs. bottom sheets in `EventPopup`). A single responsive layout that satisfies both produces compromises on both. Two complete layouts make each contract explicit and independently maintainable.

### Consequences

**Benefits:**
- Each layout is independently readable — no mental model of "at md this collapses, at lg this hides"
- Component behaviour can differ completely between layouts without conditional logic
- Adding a new page requires a deliberate layout decision, not a default

**Risks:**
- Content duplication — the same data is often passed to both layout trees
- Two trees to update when shared content changes

**Mitigations:**
- Data fetching is shared (RSC or TanStack Query); only the presentation layer is duplicated
- The canonical reference page makes the pattern immediately copyable
- The Hard Constraint in CLAUDE.md prevents drift back to hybrid responsive

---

## ADR-010 — 12-Column CSS Grid for BentoGrid (Not a Component Library)

**Date:** 2026-03
**Status:** Active

### Context
The homepage and `/profile` use a tile-based layout with precise, non-standard column spans (col-2, col-3, col-4, col-6, col-12 in the same row). Options: a component library grid (shadcn, MUI Grid, CSS Grid wrappers), or a direct CSS Grid implementation.

### Decision
`BentoGrid` is a direct CSS Grid implementation: `grid-template-columns: repeat(12, 1fr)`, `gap: 12px`, `auto-rows: minmax(120px, auto)`. Column spans are applied via inline `style` or Tailwind `col-span-*` utilities. No component library grid is used.

### Why not a component library
shadcn/ui does not ship a grid layout primitive. MUI Grid and similar impose a DOM structure, className conventions, and breakpoint systems that conflict with Tailwind v4's utility-first approach. The homepage grid has spans (col-2, col-3 in the same row) that most library grids cannot express without workarounds. A direct CSS Grid is zero-cost at runtime, has no API surface to learn, and expresses the exact layout intent.

### Consequences

**Benefits:**
- Zero runtime cost — pure CSS
- Any column span expressible without library constraints
- No version lock on a grid library
- `grid-column` is directly inspectable in devtools

**Risks:**
- No built-in responsive behaviour — mobile layout requires explicit `.bento-mobile-full` / `.bento-mobile-half` CSS classes
- `rowSpan` prop must be accepted and applied by every client tile component or the grid collapses

**Mitigations:**
- Mobile override classes are defined in `globals.css` and documented in `docs/design/DESIGN-SYSTEM.md`
- `rowSpan` requirement is a code review gate — any new tile that doesn't accept it is caught before merge
- This ADR is the decision point if shadcn/ui is ever proposed: its grid limitations are the reason it was not adopted

---

## ADR-011 — RLS as Defence-in-Depth; Canonical Policy Pattern Uses Clerk JWT Helper Functions

**Date:** 2026-03
**Status:** Active

### Context
RLS is enabled on all 19 public tables. Policies exist on all tables. However, two distinct policy patterns have accumulated across the codebase, and their relationship to the ADR-002 service-role decision needed to be formally mapped.

### Audit Results (2026-03-26)

All 19 tables have `rowsecurity = true`. Policy coverage is complete — no table is unprotected.

| Table | RLS Enabled | Policy pattern | Commands covered |
|---|---|---|---|
| `profiles` | ✅ | Pattern A (helper functions) | SELECT (own + downline + admin), UPDATE (own + admin), ALL (admin) |
| `notifications` | ✅ | Pattern A | SELECT (own, deleted_at IS NULL), UPDATE (own), ALL (admin) |
| `payments` | ✅ | Pattern A + raw JWT sub | SELECT (own), INSERT (own, logged_by_admin guard), UPDATE (admin-logged only), ALL (admin+core) |
| `trip_registrations` | ✅ | Pattern A | SELECT (own), INSERT (own), ALL (admin) |
| `event_role_requests` | ✅ | Pattern A | SELECT (own), INSERT (own), ALL (admin) |
| `abo_verification_requests` | ✅ | Pattern A | SELECT (own), INSERT (own), DELETE (own pending) |
| `announcements` | ✅ | Pattern A | SELECT (active + role match), ALL (admin) |
| `calendar_events` | ✅ | Pattern A | SELECT (N21 public, Personal member+), ALL (admin) |
| `quick_links` | ✅ | Pattern A | SELECT (role match), ALL (admin) |
| `home_settings` | ✅ | Pattern A | SELECT (true), ALL (admin) |
| `trips` | ✅ | Pattern A | SELECT (member+), ALL (admin) |
| `tree_nodes` | ✅ | Pattern A | SELECT (own subtree + admin), ALL (admin) |
| `los_members` | ✅ | Pattern A | SELECT (own ABO match), ALL (admin) |
| `guides` | ✅ | **Pattern B** (`auth.jwt() ->> 'user_role'`) | SELECT (published + role, or admin/core), INSERT/UPDATE/DELETE (admin) |
| `bento_config` | ✅ | **Pattern B** (`auth.jwt() ->> 'user_role'`) | SELECT (authenticated), UPDATE (admin) |
| `social_posts` | ✅ | **Pattern B** (`auth.jwt() ->> 'user_role'`) | SELECT (authenticated), INSERT/UPDATE/DELETE (admin) |
| `member_vital_signs` | ✅ | **Pattern B** (mixed: `auth.jwt() ->> 'sub'` + `auth.jwt() ->> 'user_role'`) | SELECT (own profile_id or admin), INSERT/DELETE (admin) |
| `vital_sign_definitions` | ✅ | **Pattern B** (`auth.jwt() ->> 'user_role'`) | SELECT (authenticated), INSERT/UPDATE/DELETE (admin) |
| `payable_items` | ✅ | **Pattern B** (`auth.jwt() ->> 'user_role'`) | SELECT (active, all), ALL (admin+core) |

### The Two Patterns

**Pattern A — canonical, uses project helper functions:**
```sql
-- Role check
is_admin()                          -- wraps get_my_role() = 'admin'
get_my_role()                       -- reads request.jwt.claims -> 'user_role'
-- Identity check
get_my_profile_id()                 -- subselect: profiles.clerk_id = get_my_clerk_id()
get_my_clerk_id()                   -- reads request.jwt.claims -> 'user_id'
-- Tree scope (2612-DEV-964)
get_my_tree_path()                  -- SECURITY DEFINER: the caller's own tree_nodes.path
```
These functions read the `user_id` claim from `request.jwt.claims`, which is the Clerk user ID passed via the custom JWT template.

**Pattern B — inconsistent, uses raw JWT accessors:**
```sql
auth.jwt() ->> 'user_role'          -- reads role directly from JWT (works if claim exists)
auth.jwt() ->> 'sub'                -- reads Supabase Auth subject (WRONG for Clerk users)
```
`auth.jwt() ->> 'sub'` resolves to the Supabase Auth UUID, which does not exist for Clerk-authenticated users. Any policy using `auth.jwt() ->> 'sub'` for identity matching (as in `member_vital_signs`) will never match a Clerk user. This policy is silently non-functional for its intended purpose.

### Decision
1. **RLS remains defence-in-depth** (ADR-002 unchanged). The service role is the primary access control mechanism for all server routes. RLS protects against direct DB access, future anon client usage, and Supabase Studio access.
2. **Pattern A is the canonical policy pattern** for all new and migrated policies. No new policy may use `auth.jwt() ->> 'sub'`. No new policy may use raw `auth.jwt()` accessors when a helper function covers the same check.
3. **Pattern B tables are flagged for remediation** in SEQ261–265. Priority order: `member_vital_signs` first (has a broken `sub`-based identity check), then the remaining Pattern B tables.
4. **The `member_vital_signs` SELECT policy using `auth.jwt() ->> 'sub'`** must be replaced with `get_my_profile_id()` in the remediation ticket.

### Helper Functions Reference

| Function | Reads from JWT | Returns |
|---|---|---|
| `get_my_clerk_id()` | `request.jwt.claims -> 'user_id'` | `text` (Clerk user ID) |
| `get_my_profile_id()` | via `get_my_clerk_id()` → profiles lookup | `uuid` (profiles.id) |
| `get_my_role()` | `request.jwt.claims -> 'user_role'` | `user_role` enum |
| `is_admin()` | via `get_my_role()` | `boolean` |
| `get_my_tree_path()` | via `get_my_clerk_id()` → own `tree_nodes` row | `ltree` (NULL when the caller has no node) |

**Policies on `tree_nodes`, or that read it, use `get_my_tree_path()`** (2612-DEV-964). A `tree_nodes` policy that selects from `tree_nodes` re-applies itself and raises "infinite recursion detected in policy". The helper is SECURITY DEFINER so its own lookup skips RLS; it returns only the caller's row.

### Consequences

**Benefits:**
- All new policies use consistent, readable helper functions — no raw JWT path spelunking
- Broken `auth.jwt() ->> 'sub'` policies are identified and scheduled for remediation
- Defence-in-depth layer is fully mapped — no surprises if a future engineer introduces a non-service client

**Risks:**
- Pattern B tables currently have non-functional identity-matching policies (vacuous — they pass for admin role checks but fail for member-owned-row checks). This is acceptable today only because service-role bypasses all RLS. If a non-service client is ever introduced without fixing Pattern B first, member data isolation breaks silently.
- `payments` SELECT/INSERT policies use inline `auth.jwt() ->> 'sub'` for profile_id resolution — this is also Pattern B and should be migrated to `get_my_profile_id()` in SEQ263.

**Mitigations:**
- SEQ261–265 (remediation tickets) are in the backlog and unblocked after this audit
- The broken `sub`-based policy on `member_vital_signs` is explicitly called out above
- A new hard rule is added to CLAUDE.md: new RLS policies MUST use Pattern A helper functions

---

## ADR-012 — Feature-Based Folder Structure: Co-locate Route-Scoped Components

**Date:** 2026-03
**Status:** Active

### Context
All React components currently live under `/components`, regardless of how many routes consume them. The directory has grown to include feature-specific subdirectories (`components/about`, `components/admin`, `components/trips`, `components/calendar`, `components/notifications`, `components/events`) that map 1:1 to a single route or route group. Only `components/layout`, `components/bento`, and `components/ui` contain genuinely shared, cross-route components.

This creates two problems:
1. **Navigation cost.** Finding the component for a given route requires knowing it lives in a sibling directory, not the route directory.
2. **Implicit coupling.** A component in `components/trips` looks available to any route, even if extracting it would require significant interface changes.

### Decision
Components that are consumed by exactly one route (or route group) MUST live co-located inside that route's directory, in a `components/` subdirectory:

```
app/(dashboard)/trips/components/    # components only used in /trips routes
app/(dashboard)/about/components/    # components only used in /about
app/admin/members/components/        # components only used in /admin/members
```

Components used by two or more **unrelated** routes remain in `/components` under the appropriate subdirectory.

**The rule, stated precisely:**
> A new component MUST be created co-located with the route it belongs to. It MAY be promoted to `/components` only if it is subsequently consumed by a second unrelated route. No new files are added directly to `/components` or any of its subdirectories unless the component is used by 2+ unrelated routes at the time of creation.

**Existing components are not migrated by this ticket.** Migration is a separate workstream, ticket-by-ticket, and will not be retroactively applied here.

### Exempt from co-location (always in `/components`)

| Directory | Reason |
|---|---|
| `components/layout` | Header, Footer, UserDropdown, UserPopup — consumed by the root layout, applies to all routes |
| `components/bento` | BentoCard, BentoGrid — used on homepage and `/profile` (two unrelated routes) |
| `components/ui` | Drawer, Skeleton, and any future primitive UI components — explicitly cross-feature |

### Current state — directories flagged for migration in future tickets

| Current path | Target path | Scope |
|---|---|---|
| `components/about` | `app/(dashboard)/about/components` | Single route |
| `components/admin` | `app/admin/[subroute]/components` per subroute | Admin route group |
| `components/trips` | `app/(dashboard)/trips/components` | Trips route group |
| `components/calendar` | `app/(dashboard)/calendar/components` (if member-only) or stays shared | Check usage |
| `components/events` | `app/(dashboard)/[route]/components` (check which routes use EventPopup) | Check usage |
| `components/notifications` | `app/(dashboard)/[route]/components` or stays shared | Check usage |

Migration tickets must verify import usage before moving any file.

### Why not leave everything in `/components`
The flat `/components` structure works until it doesn't. The tipping point is reached when the component count makes it unclear whether a given component is safe to modify (it might be used by more routes than expected) or where to look for a route-specific component. The `/components/admin` subdirectory already has multiple components that are admin-only — keeping them there provides no meaningful sharing benefit.

### Consequences

**Benefits:**
- Route directory is self-contained — all code relevant to a route is in one place
- Reduced surface area for unintended coupling between features
- Deleting a route is now a single directory deletion, not a hunt across `/components`

**Risks:**
- Two locations for components until migration is complete — developers must know the rule to find the right place
- Promoting a co-located component to `/components` requires a move + import update across all consumers

**Mitigations:**
- The rule is in CLAUDE.md: new components follow co-location from today. Migration is incremental.
- The "2+ unrelated routes" promotion bar is explicit — no ambiguity about when to promote
- `components/layout`, `components/bento`, and `components/ui` are permanently exempt and documented as such

---

## ADR-013 — shadcn/ui as the Mandatory Primitive Library for Interactive Components

**Date:** 2026-03
**Status:** Active

### Context
Before this decision, interactive primitives (drawers, dropdowns, popovers, dialogs, tooltips, selects) were hand-rolled components. Hand-rolled primitives consistently lack: correct focus trapping, Escape-key handling, ARIA attributes, scroll-lock on mobile, and portal rendering to avoid z-index collisions. These defects are non-obvious and do not cause test failures — they surface as accessibility regressions and mobile UX bugs.

shadcn/ui was installed in SEQ247 (commit ff0da51). It wraps Radix UI primitives, which are headless and fully accessible by default. The component source is vended directly into `components/ui/` — it is owned code, not a runtime dependency.

### Decision
Any new interactive primitive — dialog, popover, dropdown menu, sheet, tooltip, select, combobox, alert dialog — **MUST** use the corresponding shadcn/ui component. Hand-rolling an equivalent is prohibited.

Existing hand-rolled components (`Drawer.tsx`, `UserDropdown`, `UserPopup`, `NotificationPopup`, `EventPopup`) are scheduled for migration in SEQ267–271. Until migrated, they remain in place; do not extend them.

### Why shadcn/ui over other options
- **Radix UI primitives** (what shadcn wraps) handle focus trap, ARIA, keyboard nav, and scroll-lock correctly by default — these are non-trivial to implement correctly by hand.
- **Owned source** — `npx shadcn@latest add <component>` copies the component source into `components/ui/`. There is no runtime dependency on shadcn; Radix UI packages are the only addition to `node_modules`. The component can be modified freely.
- **Tailwind-styled** — styling uses the same Tailwind utility classes already in the project. No CSS module conflicts, no CSS-in-JS.
- **Not a grid library** — ADR-010 explicitly excluded shadcn from layout primitives. This ADR applies only to interactive components. The BentoGrid is not affected.

### Scope

| Primitive | shadcn component | Install command |
|---|---|---|
| Modal/dialog | `Dialog` | `npx shadcn@latest add dialog` |
| Slide-in panel | `Sheet` | `npx shadcn@latest add sheet` |
| Anchored overlay | `Popover` | `npx shadcn@latest add popover` |
| Dropdown menu | `DropdownMenu` | `npx shadcn@latest add dropdown-menu` |
| Destructive confirm | `AlertDialog` | `npx shadcn@latest add alert-dialog` |
| Option selector | `Select` | `npx shadcn@latest add select` |
| Searchable selector | `Combobox` | `npx shadcn@latest add command` + popover |
| Hover hint | `Tooltip` | `npx shadcn@latest add tooltip` |

### Installation note
`npx shadcn@latest init` was intentionally NOT run in SEQ247 — the CLI assumes Tailwind v3 and would have corrupted `globals.css`. Components are added individually via `npx shadcn@latest add <component>`, but each install still needs a diff review because it may also touch `globals.css` and other shadcn-managed files. This is the correct workflow for this stack.

### Consequences

**Benefits:**
- Focus trap, Escape-to-close, ARIA roles, and scroll-lock are correct by default on all new interactive components
- Consistent keyboard navigation across all interactive surfaces
- Reduced per-ticket scope — interactive behaviour is handled by Radix; only styling and props need attention
- Mobile layout law (390px) is easier to satisfy — Sheet slides from bottom on mobile by default

**Risks:**
- shadcn components inject CSS variables into `globals.css` on install if not carefully reviewed — must be checked against `brand-tokens.css` after each `add`
- Radix portals render outside the React tree, which can cause z-index conflicts with heavily layered tiles on pages that have both
- The Tailwind v4 / shadcn CSS variable system has a known friction point: shadcn expects `--background`, `--foreground`, etc., which may conflict with existing `--bg-global`, `--text-primary` tokens

**Mitigations:**
- After every `npx shadcn@latest add`, review the diff in `globals.css` before committing — revert any injected `@layer base` blocks that conflict with `brand-tokens.css`
- Z-index conflict: use `style={{ zIndex: 50 }}` on the portal container if a shadcn overlay appears behind a stacked tile layer
- CSS variable naming conflict: shadcn components in `components/ui/` can be edited post-install to reference project tokens (`var(--bg-card)` instead of `var(--card)`) — this is expected and permitted

---

## ADR-014 — Cookie-Based Transport for UI Preference Synchronisation

**Date:** 2026-03-28
**Status:** Active

### Context
The font-size scaling feature (SEQ272–274) requires UI preferences to be applied before first paint to avoid a flash of unstyled/wrong-size content (FOUC). Two approaches were evaluated:

**Option A — `localStorage` + inline blocking script:**
Write the preference to `localStorage` on mutation. On every page load, inject a synchronous `<script>` in `<head>` that reads `localStorage` and applies the `data-font-size` attribute to `<html>` before the browser paints. Requires `suppressHydrationWarning` on `<html>` because the server renders a different attribute value than the client script sets.

**Option B — Cookie as boot transport (chosen):**
Write a lightweight cookie (`tevd-font-size`) on mutation. `app/layout.tsx` reads the cookie server-side via `cookies()` from `next/headers` and applies `data-font-size` directly to `<html>` in the server-rendered HTML. No inline script needed. No hydration mismatch — server and client render identical HTML.

### The flaw in Option A
`localStorage` is device-local and not available on the server. This means:
- A user with preference `lg` who logs in on a new device gets no cookie, no `localStorage` entry, and no inline script value — the page renders `md`, then shifts to `lg` after `useFontSize` mounts and fetches `ui_prefs`. This is a FOUC on every new device, every incognito session, and every cache clear.
- More critically: the tevd-portal root layout is already dynamic because `clerkMiddleware` in `proxy.ts` reads session cookies on every request. Avoiding a server-side cookie read to "prevent making the layout dynamic" is a false optimisation — the layout is already dynamic. Option A pays the dynamic rendering tax without the UX benefit.

### Decision
UI preferences that affect the initial render (font size, and any future cosmetic preferences) use a cookie as the boot transport layer:

1. **Source of truth:** `profiles.ui_prefs` (JSONB). Cross-device, persisted in the database.
2. **Boot transport:** A named cookie (e.g., `tevd-font-size=lg`). Device-local. Set by the client on mutation. Read by `app/layout.tsx` on every request.
3. **SSR execution:** `app/layout.tsx` reads the cookie via `cookies()` and applies the `data-*` attribute to `<html>`. Server and client render identical HTML. No `suppressHydrationWarning`.
4. **Mutation:** Client updates DOM attribute → writes cookie → PATCHes `/api/profile` (fire and forget).
5. **Cross-device reconciliation:** `useFontSize` hook reads `ui_prefs` from the profile API on mount. If it differs from the current DOM attribute (which reflects the cookie), it reconciles: updates DOM and overwrites the cookie. This is the one-time sync path for new devices.

**Do not use `localStorage` for any preference that needs to be applied at SSR time.** See Consequences.

### FOUC Contract

| Scenario | Outcome |
|---|---|
| Returning user, same device | ✅ Zero FOUC. Cookie present → server renders correct attribute. |
| Returning user, new device / incognito | ⚠️ One-time FOUC on first load only. Server renders `md` (no cookie) → hook reconciles after profile fetch → cookie set → all subsequent loads FOUC-free. |
| Mutation | ✅ Immediate DOM update (optimistic). Cookie written synchronously. |
| Cookie tampered / invalid value | ✅ `app/layout.tsx` validates and falls back to `'md'`. |

The one-time new-device FOUC is an **accepted engineering tradeoff**. Eliminating it would require a blocking DB read in the root layout on every request to resolve `ui_prefs` without a client round-trip — an anti-pattern for a purely cosmetic preference.

### Responsibility Boundaries

| Layer | Owns |
|---|---|
| `app/layout.tsx` | Reads cookie. Applies `data-*` attribute to `<html>`. Validates value. |
| `useFontSize` hook | Reads `ui_prefs` from API. Reconciles DOM on mount if cookie differs. Writes cookie on mutation. PATCHes `/api/profile`. |
| `/api/profile` PATCH | Merges preference key into `ui_prefs` JSONB without clobbering other keys. |

Full sequence diagram: `docs/architecture/ui-state-sync.md`.

### Extending This Pattern
Any future cosmetic preference that must be applied at SSR time follows this same pattern: named cookie + `app/layout.tsx` read + dedicated hook. Do not use `localStorage`. Do not use inline `<script>` tags in `<head>`.

### Consequences

**Benefits:**
- Zero FOUC for all returning sessions on any device
- No inline script tag in `<head>` — no HTML parser blocking
- No `suppressHydrationWarning` — server and client agree on the rendered HTML
- Pattern is straightforward to extend to future preferences
- Exploits the existing dynamic rendering cost of Clerk auth — no additional infrastructure cost

**Risks:**
- One-time FOUC on first login per device is unavoidable without a blocking DB read (accepted)
- Cookie is device-local — cross-device sync depends on `useFontSize` reconciliation after profile load
- Cookie can be cleared by the user; the next load will FOUC once and re-sync (acceptable — same as new device)

**Mitigations:**
- The one-time FOUC is documented as accepted in this ADR and in `docs/architecture/ui-state-sync.md`
- Cookie validation in `app/layout.tsx` prevents injection of arbitrary `data-font-size` values
- `useFontSize` reconciliation on mount ensures `ui_prefs` always wins over a stale or missing cookie

---

## ADR-015 — Autonomous Tile Pattern for Profile Section Components

**Date:** 2026-04-06
**Status:** Active

### Context
`app/(dashboard)/profile/page.tsx` accumulated 10 `useQuery` calls, 7 `useMutation` calls, 7 drawer open states, and 7 inline drawer JSX blocks in a single 1,600-line file. All section data was fetched at the page level and passed down as props. The file became expensive to reason about and fragile to modify.

The four "core" sections (`PersonalDetailsContent`, `AboInfoContent`, `TravelDocContent`, `UserSettingsContent`) were already extracted to files in a prior ticket. This ADR governs the pattern for the remaining sections: Trips, Payments, Vitals, Participation, Calendar, Stats, Admin.

### Decision

Each profile section is an **autonomous tile component**. It:

1. **Owns its data fetching.** The section component contains its own `useQuery` call(s). No data is passed to it as props from `page.tsx`.
2. **Owns its mutations.** Any write operations (cancel trip, submit payment, regenerate token) live inside the section, not in page.tsx.
3. **Owns its drawer.** If the section has a full-list drawer or a form drawer, the drawer JSX and its open/close `useState` live inside the section file.
4. **Returns a renderable node.** The section component renders its own tile card. Page.tsx places it into the bento grid but does not inspect its internals.

`page.tsx` is reduced to: bento order state, collapse state, DnD context, the single `useQuery(['profile'])` that gates the page, and the grid shell.

### Cross-Section Data Dependency Rule

When one section needs data logically owned by another section (example: `PaymentsSection` needs `cancelledTripIds` which comes from trips data), the section that needs the data **duplicates the query** using the same TanStack Query key. TanStack Query deduplicates the network request — only one fetch is made. The section derives what it needs from its own query result.

This is preferred over:
- Hoisting the data to page.tsx and passing it as a prop (re-couples page.tsx to section internals)
- Creating a shared context/store for cross-section data (premature — only one cross-section dependency exists today)

### `minHeight` Strategy

Each section reports a **static `minHeight`** constant (one of `BENTO_HEIGHT.S`, `BENTO_HEIGHT.M`, `BENTO_HEIGHT.L`). The `bentoMinHeight(itemCount)` function that derived height from data length is deleted. Static heights avoid the situation where page.tsx must know section data to compute layout metrics — which would re-couple them.

### Scope

This pattern applies to profile section components only. It is not a general application-wide pattern. Other pages with multiple queries may choose different data organisation strategies.

### Why not a single profile context/provider
A `ProfileContext` could make all fetched data available to any section without prop-drilling. The problem: all queries would still be triggered from a single mount point, which means data for hidden or conditional sections (Trips only shown if `hasTrips`, Stats only shown if `abo_number`) is still fetched eagerly. The autonomous tile pattern is more efficient — each section gates its own `enabled` flag and fires only when its conditions are met.

### Consequences

**Benefits:**
- `page.tsx` drops from ~1,600 lines to ≤150 lines
- Adding or removing a section requires touching only the section file and the `bentoMap` entry in page.tsx
- Each section is independently testable — it has a well-defined props contract and owns all its state
- Conditional sections (`enabled: !!aboNumber`) only fetch when their data is actually needed
- The `cancelledTripIds` cross-section dependency is handled by query deduplication — zero coupling at the component level

**Risks:**
- If the same query is duplicated across sections, cache invalidation must use the same query key — sections cannot silently rename query keys
- The query key contract (`['profile-trips']`, `['profile-generic-payments']`, etc.) becomes load-bearing. It is documented in `docs/features/profile-refactor.md`

**Mitigations:**
- All query keys are defined as string constants or documented explicitly. Any section that duplicates a query uses the identical key.
- `page.tsx` retains `useQuery(['profile'])` as the single auth/identity gate — sections receive `profileId` and `role` as props to set their `enabled` flags. They do not re-fetch the profile themselves.

---

## ADR-016 — ABO Co-ownership: Primary/Secondary Profile Model over `abo_partnerships` Table

**Date:** 2026-05-08
**Status:** Active

### Context
Amway allows two spouses to share a single ABO (distributor) number. Both are legally equal co-owners of the business. The portal previously assumed a strict 1:1 mapping between a profile and an ABO number. This broke the following user journeys when a spouse pair tried to register: the second spouse would be rejected by the `abo_already_claimed` guard in `verify-abo/route.ts`.

Both spouses need to independently:
- Register for trips and events
- Have their own vital signs
- Have their own travel documents and calendar feed
- Request event roles

Both spouses need to share:
- LOS tree position (one ABO = one node in `tree_nodes`)
- LOS summary stats and upline display on `/profile`

Two design options were evaluated:

**Option A — `primary_profile_id` column on `profiles` (chosen)**
One profile is the primary: owns the `tree_nodes` row, goes through normal ABO verification. The second is a secondary: linked via `primary_profile_id` FK on `profiles`, borrows tree position at read time via a two-line proxy in affected routes.

**Option B — `abo_partnerships` junction table**
Both profiles are equal. Partnership is a separate entity: `abo_partnerships(id, profile_a, profile_b, abo_number)`. Tree position resolved by joining through the partnership table for both members.

### Decision
Option A (`primary_profile_id` on `profiles`) is implemented as the current solution. Option B (`abo_partnerships`) is the acknowledged long-term target state.

### Why Option A over Option B now
`tree_nodes`, `upsert_tree_node`, `get_core_ancestors`, `rebuild_tree_paths`, and the LOS import pipeline (`import_los_members` RPC) were all built assuming one profile = one tree node. Making them partnership-aware requires modifying Postgres RPCs that run against production data during LOS import — the highest-risk operation in the portal. Option A defers that risk: only read-path routes need a proxy (`primary_profile_id ?? profile.id`), not the write path or RPCs.

`import_los_members` writes to `los_members` (the external Amway data table) and has no join to `profiles` — it is unaffected by the non-uniqueness of `abo_number` in `profiles`.

At zero spouse pairs in production today, paying the full `abo_partnerships` cost upfront is unjustified.

### `primary_profile_id` semantics

| Value | Meaning |
|---|---|
| `NULL` | Primary or standalone account. Normal behaviour. 99%+ of all profiles. |
| `NOT NULL` | Secondary/spouse account. Borrows LOS tree position from primary. |

The secondary profile:
- Has its own `profiles` row, Clerk account, email
- Has the same `abo_number` written at approval time (correct — they share the ABO contract)
- Has NO `tree_nodes` row — never created, never passed to `upsert_tree_node`
- Resolves LOS position at read time via `primary_profile_id` in affected routes

### Routes with proxy fix required
- `app/api/profile/los-summary/route.ts` — `treeProfileId = profile.primary_profile_id ?? profile.id`
- `app/api/profile/upline/route.ts` — same pattern
- `app/api/admin/members/[id]/route.ts` — GET resolves `tree_nodes` via primary when profile is secondary
- `notify_*` RPCs that call `get_core_ancestors` — only relevant if secondary reaches `core` role (Ticket 2 role guard prevents this for now)

### Invariants enforced at the database level
- FK `primary_profile_id → profiles(id) ON DELETE SET NULL` — if primary is deleted, secondary link is cleared (not hard-blocked; app-layer prevents deletion when secondary exists)
- `UNIQUE INDEX profiles_primary_profile_id_key WHERE primary_profile_id IS NOT NULL` — enforces max one secondary per primary; NULLs excluded so standalone profiles are unaffected

### Invariants enforced in application code
- A secondary (`primary_profile_id IS NOT NULL`) cannot be someone else's primary — enforced in the spouse link approval route
- Deletion/demotion of a primary is blocked when a secondary exists — enforced in `app/api/admin/members/[id]` PATCH
- `promote_to_primary` is an atomic RPC: transfers `tree_nodes` row + `rebuild_tree_paths` + swaps `primary_profile_id` values
- Partnership dissolution: secondary → `primary_profile_id = NULL`, `abo_number = NULL`, `role = 'guest'`

### Migration path to `abo_partnerships` (future)
When the LOS layer is next touched for a substantial reason, migrate as follows:
1. Create `abo_partnerships(id, profile_a, profile_b, abo_number, created_at)` with `UNIQUE(profile_a)` and `UNIQUE(profile_b)`
2. Data migration: for each profile where `primary_profile_id IS NOT NULL`, insert a partnership row (`profile_a = primary_profile_id`, `profile_b = profile.id`)
3. Make `upsert_tree_node`, `get_core_ancestors`, and the import pipeline partnership-aware
4. Drop `primary_profile_id` column

The data migration is trivial — one INSERT per partnership row. The RPC refactor is the real cost and should be scoped as a dedicated ticket.

### Consequences

**Benefits:**
- Zero blast radius on existing LOS infrastructure (RPCs, import pipeline, tree operations)
- Read-path proxy is two lines per affected route — contained, mechanical, low-risk
- All independent-participation domains (trips, vitals, events, payments, documents, calendar) work without any changes
- Reversible: migration to `abo_partnerships` requires only a data migration + RPC refactor, no structural change to existing features

**Risks:**
- `primary_profile_id IS NOT NULL` checks must be added to every new route that walks `tree_nodes` — this is a convention, not enforced by the type system
- The hierarchy encoded in `primary_profile_id` (primary vs. secondary) does not exist in the Amway domain — both spouses are equal co-owners
- If `primary_profile_id` is treated as a permanent first-class concept by future engineers, the proxy pattern will calcify and the `abo_partnerships` migration will become harder

**Mitigations:**
- This ADR explicitly names `primary_profile_id` as a stepping stone, not a permanent design
- `abo_partnerships` is named as the target state with a concrete migration path above
- The `promote_to_primary` RPC makes the hierarchy fluid — it can be reversed by admin at any time

---

## ADR-017 — Zoom Webinar Registrants for Online Event Access

**Date:** 2026-11-24
**Status:** Active (2026-11-29). The live-session questions were answered in #773; those still marked "Untested" below did not block the decision, and the module built on it shipped in #774.

### Context
Ticketing (#772) needs a personal Zoom link per person, per session, without a Zoom account. Candidates were Zoom Events (A), webinar registrants (B) and meeting registrants (C). The owner decided attendees do not speak, which removes C. A was not tested: the app's token has no Zoom Events scope (`GET /zoom_events/hubs` returns 401, code 104).

### Decision
Use webinar registrants (`POST /webinars/{id}/registrants?occurrence_ids={session}`), with `registration_type: 2`.

### Evidence
From `scripts/zoom-probe.mjs`, plus a live session hosted by the owner and one-off API calls for questions 3 to 5, 7 and 9 and manual approval, all against a throwaway weekly webinar on 2026-11-24. "Untested" means nothing here supports an answer yet.

| # | Question | Answer |
|---|---|---|
| 1 | One session of a series | Yes with `registration_type` 2 or 3: 201, `occurrences: [one]`, listed in that session only. With type 1 the `occurrence_ids` argument is ignored without an error and the person is listed in every session checked. Omitting `occurrence_ids` under type 2 registers the first session. How far a series can run and how sessions are added: untested |
| 2 | Personal link | Yes. Different emails get different `registrant_id` and `join_url`. Same email, same session: 201 with the same id and link. Same email, other session: new id and link |
| 3 | No Zoom account | Yes, in the browser: two attendees joined live without a Zoom account and without entering a passcode, name or email. Joining through the Zoom app: untested |
| 4 | Forwarded link | With `allow_multiple_devices: false`, a second device is refused while the owner is in ("You've already joined this meeting on another device.") and the owner stays in. After the owner leaves, the link works on another device, under the owner's name. One device at a time, not one person |
| 5 | Display name, rename lock | Yes: the host sees the registered name. Attendees cannot rename themselves; only the host can. Someone signed in to Zoom under another name: untested |
| 6 | Zoom's own email | `registrants_confirmation_email: false` and `registrants_email_notification: false` are accepted and read back. That no email arrives: untested (the probe uses undeliverable addresses) |
| 7 | Register after start | Yes: a person registered after the start joined with their link |
| 8 | Our own id | Not through `comments`: sent on create, read back empty; other fields untested. Repeating a create returns the same registration for the same (email, session) but overwrites the name |
| 9 | Cancel, rename | `action: cancel` returns 204 and leaves the person `denied`; registering them again fails with 400, code 3033. `DELETE ...?occurrence_id=` returns 204, and registering again works with a new id and link. DELETE without `occurrence_id` fails with 400, code 300. DELETE during the session does **not** remove someone already in; once they leave, their link asks for registration instead of admitting them. Rename: register again with the new name; same id and link, and the new name shows after leaving and rejoining, not live |
| 10 | Limits | Same email, same session: calls 1 to 3 return 201; call 4 returns 429 until 00:00 UTC. Four calls for one email in four different sessions all return 201, so the limit is not per email across the series. Call 3 already carries `Retry-After`, so that header alone does not mean failure |
| 11 | Join webhook | Untested |
| 12 | Scopes | The app holds nearly every meeting, webinar and device scope. The owner decided on 2026-11-24 to keep them and not trim per feature, so a leaked `ZOOM_CLIENT_SECRET` exposes all of them. Expected minimum, not confirmed by trimming: `webinar:read:webinar:admin`, `webinar:read:list_registrants:admin`, `webinar:write:registrant:admin`, `webinar:delete:registrant:admin`. The probe also needs `webinar:update:webinar:admin`, `webinar:read:registrant:admin` and `webinar:update:registrant_status:admin` |

### Settings for every ticketed webinar
Set these **before the first registration**: `registration_type: 2`, `approval_type: 1`, `registrants_confirmation_email: false`, `registrants_email_notification: false`, `meeting_authentication: false`, `allow_multiple_devices: false`, `show_share_button: false`.

### Why manual approval
A dead link leads to Zoom's public registration form. Under `approval_type: 0` a registration is approved at once, so self-registering there would presumably give a free seat (not tried). Under `approval_type: 1` an API registration returns `pending` with a `join_url`; `PUT /registrants/status` with `action: approve` returns 204, keeps the same link, and repeating the create afterwards stays `approved`. So `register` is create, then approve. Untested: that a pending link does not admit, that a form registration lands as pending, and whether Zoom emails anyone about it.

### Consequences

**Benefits:**
- One personal link per person per session, with retries that return the same link without our own id

**Risks:**
- Moving a webinar from `registration_type` 3 to 1 removed its registrations, and moving back did not restore them. The same is assumed for type 2: all sold links would be lost
- A retry sent with an old name undoes a rename
- A cancelled person could not be registered again for that session
- A revoked person already in the session stays until they leave or the host removes them
- A link can be handed on after its owner leaves

**Mitigations:**
- The portal never writes webinar settings; linking a series checks `registration_type` is 2 and `approval_type` is 1, and refuses otherwise
- Revoking uses DELETE with `occurrence_id`, never `cancel`
- Retries send the current name from our row
- The admin void action tells staff to remove a person who is already in by hand

### Amendment 2026-11-29 (#859): one-off webinars and who owns which field
**One-off webinars.** A one-off webinar (Zoom `type: 5`) can be linked as well as a recurring one with fixed times (`type: 9`). It has one session, stored with the webinar's own id as `zoom_session_ref`. Registrant calls for it send no `occurrence_ids` or `occurrence_id`; Zoom documents both as optional. Linking it checks `approval_type: 1`. `registration_type` applies to recurring webinars only.

**Ownership.** On a `source: 'zoom'` row, Zoom owns the title, the description (copied from the agenda) and the times. Every import copies them again, so an edit made on the site is overwritten. The site owns everything else: price, location, roles, capacities, access and visibility. The portal still never writes to Zoom.

**One writer per field (#865).** When a Zoom row takes over its Google copy (#851), the claim sets only `google_event_id`. Later Google syncs never write a `source: 'zoom'` row's content (`shouldUpdateExisting` in `supabase/functions/sync-google-calendar/diff.ts`), so Zoom's title, description and times and the site's location are never replaced by Google's copy of them. Google's deletion and cancellation handling is unchanged.

**Picking from a list.** Admins pick the webinar from `GET /users/me/webinars?type=upcoming`, filtered by `ZOOM_ALLOWED_EVENT_IDS` outside production. This needs `webinar:read:list_webinars:admin`. Without that scope, the form falls back to typing the id.

### Amendment 2026-12-01 (#976): an admin's import sets the registration settings
Nobody remembered to set Zoom's registration settings by hand, so imports were refused. When an admin imports a webinar (`importSeries` with `fixSettings`, used only by `POST /api/admin/zoom/series`), the portal now writes the settings it needs with `PATCH /webinars/{id}`: `approval_type: 1` (manual approval, which also turns registration on) and, for a recurring webinar, `registration_type: 2`. It then reads the webinar again and refuses if Zoom kept the old values. This replaces the mitigation "the portal never writes webinar settings"; the risk it covered still holds, so `registration_type` is changed only when the webinar has no approved or pending registrants, and the import is refused with `has_registrants` otherwise. A recurring webinar with no fixed time (type 6) is still refused. The daily and webhook re-reads never write to Zoom. Needs `webinar:update:webinar:admin` and `webinar:read:list_registrants:admin`.

---

## ADR-018 — Scheduled Jobs as Secret-Guarded Routes

**Date:** 2026-11-24
**Status:** Active

### Context
Ticketing (#772) needs scheduled work that uses Node code: the Zoom client, email templates, ticket logic. Edge Functions cannot import `lib/server`, and a second copy would drift.

### Decision
`POST /api/internal/jobs/[job]` runs a named job. It is in `PUBLIC_ROUTE_PATTERNS` because no user is present, and checks `x-sync-secret` against `SYNC_SECRET` with `timingSafeEqual`. `pg_cron` calls it with `net.http_post`, reading `app_base_url` and `sync_secret` from Vault inside the cron statement. Where `app_base_url` is absent (DEV, local) no row matches and nothing is called; run the job by hand with `curl`.

### Consequences
- Jobs must be idempotent: `pg_net` does not retry, but a person may run a job twice.
- A rotated `SYNC_SECRET` must change in Vercel and Vault together.
- Responses carry counts only, never attendee data.

---

## ADR-019 — Stripe Checkout for Event Tickets

**Date:** 2026-11-24
**Status:** Active. Amends ADR-004: the dual-approval ledger stays for trips and fees; tickets are the one flow with a processor.

### Decision
Stripe Embedded Checkout (`ui_mode: 'embedded_page'`, cards, EUR), API version pinned in `lib/server/stripe/client.ts`. Price and entries come from `ticket_products`, never from the request. The webhook and the return page both call `fulfillOrder`; the SQL function issues the pass once and the email claim sends once. Stripe's emailed receipt is the only receipt. Tickets are non-refundable; a full refund or a dispute voids the pass.

### Consequences
- A mismatch of amount or currency never fulfils; admins are alerted.
- Stripe does not order events, so a refund that arrives before its pass is answered 500 and redelivered.
- Voiding does not remove a person already inside a Zoom session.

### Amendment 2026-11-29 (#862): several tickets in one order
One order may buy up to 20 tickets (`MAX_TICKET_QUANTITY`, `lib/events/ticket-quantity.ts`; a CHECK on `ticket_orders.quantity`) of one event's `single` product. There is no discount: the total is the price times the quantity, stored at checkout and compared with Stripe as before. Packs and door purchases stay one per order, because a pack is one person's entries and a door purchase admits the buyer tonight.
- **One pass per named person.** The buyer names everyone at checkout; every email must differ. `fulfill_ticket_order_v2` issues one pass per person (`order_seq` 1 is the buyer's) and each gets their own code, QR and email. Every per-pass rule (admission, join link, voiding) works unchanged.
- **Money.** A full refund or a dispute voids every pass of the order. A partial refund only alerts the admins: which tickets it covers is their call. Since 2612-DEV-930 every refund is also recorded on the order (`ticket_orders.refunded_cents`, Stripe's cumulative `amount_refunded`, which only grows; `refunded_at`), so revenue can be reported net of refunds.
- **Not yet.** Changing who a ticket is for after payment is a later follow-up; Stripe's receipt stays the only receipt.

### Amendment 2026-11-29 (#871): names are optional
The code is the ticket: whoever enters it may untick the holder and join under their own name and email (`redeemCode`), so a buyer need not know everyone up front.
- **Unnamed tickets.** At checkout any ticket after the first may be left empty (`null` in `ticket_orders.attendees`). `fulfill_ticket_order_v2` gives its pass the buyer's name, email and profile. Every email of a named ticket must still differ from the others and from the buyer's.
- **One email per ticket.** Each pass is still its own email, numbered "Ticket N of M" with its own subject. An unnamed one (after the first, held by the buyer) says to forward it: that email is the unit a buyer passes on. The join page tells a recipient who is not the holder to untick and add themself.
- **Changing who a ticket is for** needs no transfer flow: forward the email, or an admin corrects the pass's name and email (`passes/[id]/name`, `passes/[id]/email`). Admissions already made keep their names.
- **Lost tickets.** "Resend my tickets" covers up to `MAX_TICKET_QUANTITY` passes of one address, still within the per-address cap of 10 emails a day.

### Amendment 2026-12-18 (#1078): a single holds its place; nothing is sold past the places
Before this, a paid ticket held nothing: places were counted only when a ticket was used, so an evening could sell more tickets than it had places and refuse them at the door or the code (`TK008`).
- **A single is for one evening, online or in the room.** The buyer picks the way in on the buy page, which offers only a way with a place left; when every way is full the page says sold out and links the series' next evening. A held single is refused on any other evening (`TK004`).
- **The hold.** `create_ticket_order` checks the places and inserts the order in one call, under the event row lock (and, in person, the `'event-capacity:'` advisory lock) that `ticket_admit` takes. The order holds `quantity` places until `hold_until` (35 minutes: Stripe closes the payment at 31). Paid, each single's pass carries `hold_event_id`/`hold_mode` until it has any admission for that evening; a void pass holds nothing. A session that could not be created gives the place back at once.
- **A pack holds nothing.** Each entry takes a place when it is used: online with the code on the day, or at the door while the room has space. Booking a room place ahead with a pack entry is not built.
- **A door purchase** holds a room place while paying, then is admitted as before.
- **One count.** `places_taken(event, mode, except_pass)` is admissions (not roles) plus unpaid orders within their window plus unused held passes. `ticket_admit` passes the ticket being used, so its own hold is not counted against it; `in_person_seats_taken` and `switch_admission_mode` count holds too. The buy page reads `event_places_left`.
- **Known gap.** A payment completed after its order expired still fulfils, and its pass then holds a place that may already be taken; it is admitted past the limit only if the door or an admin lets it in.

---

## ADR-020 — A Linked Webinar Is Priced at €5 on Link

**Date:** 2026-11-29
**Status:** Active

### Context
The owner says 95% of events cost a known €5. If every linked webinar needed a product created by hand first, an event would sit "not on sale" until someone remembered. A full pricing screen would serve the remaining 5% at the cost of a new admin write path for money.

### Decision
Linking a webinar (`importSeries`, `lib/server/zoom/sessions.ts`) creates its product when none exists, at `DEFAULT_PRICE_CENTS = 500`:
- **One-off:** a per-event `single`, 1 entry. Its passes expire with the event.
- **Series:** a series `single`, 1 entry, 60 days, but only when the series has no product of any kind.

An existing product is never changed. A price an admin set, a product they switched off, or a free registration all stay as they are. The insert uses `ON CONFLICT DO NOTHING` on the existing unique indexes, so concurrent imports create one product. Exceptions (another price, or free) are edited on the event, not on a separate product screen (#860).

### Consequences
- A linked event shows its price at once.
- The €5 lives in one constant on the server and one on the admin form's note. They must change together.
- Price changes affect new orders only. A sold pass keeps what was paid (ADR-019).
- Exceptions (#860): the event's edit drawer has a Price box (`EventPriceBox`, `app/api/admin/calendar/[id]/price`, `lib/server/tickets/price.ts`) for an event with its own product: another price, or free. A series-priced event shows the series price and is not edited per event; an event that has ended is read-only. Products are never deleted: making an event free switches its paid products off. Every change writes a `ticket_audit` row (`event_price_changed`).

---

## ADR-021 — Member Notification Preferences Are Enforced Where Rows Are Written

**Date:** 2026-11-30
**Status:** Active

### Context
`notification_preferences` (in-app and email switches, per type) existed since July 2026, but only `enqueue-document-expiry` read it. In-app notifications are written by 11 SQL trigger functions and about 10 TypeScript paths, and notification emails by about 10 callers of `sendNotificationEmail`. A settings screen would have shown members switches that did nothing (#881).

### Decision
- **In-app: one `BEFORE INSERT` trigger on `member_notifications`** (`trg_member_notifications_respect_preferences`, migration `20261130000100`). It returns `NULL` (drops the row) when the recipient has `in_app_enabled = false` or `preferences.in_app.<type> = false`. No producer changes, and a new producer is covered without anyone remembering to check.
- **Email: `sendNotificationEmail({ recipientProfileId })`.** With a member recipient it also checks `email_enabled` and `preferences.email.<template>`. Mail to a non-member (guest, admin alert address) passes no profile and is unaffected. `sendTransactionalEmail` (ticket links, sign-in links, ABO verification) never checks preferences.
- **Keys are per type / per template, not per category.** `lib/notifications/registry.ts` groups them into the categories members see; the API writes every key of a switched-off category. SQL needs no category knowledge.
- **Fail open.** Only a literal JSON `false` turns a key off, and a preference read error sends the email anyway.

### Consequences
- An insert into `member_notifications` may silently produce no row. Producers must not `.select()` the row they insert (none do; see `docs/ai/GOTCHAS.md`).
- `run_los_digest` counts downline `trip_request` rows, so a member who mutes trips is not counted in their upline's digest.
- A new `notification_type` must be added to `NOTIFICATION_TYPES` and a category in the registry; `registry.test.ts` fails until it is.
- The doc-expiry email key is checked in the `enqueue-document-expiry` edge function, which deploys separately from the app (automatically on merge since 2612-DEV-954, after migrations).


---

## ADR-022 — One Registration Model and the Invite Journey

**Date:** 2026-11-30
**Status:** Accepted, not yet built. Epic #883 builds it one PR at a time; each PR amends this ADR if it has to deviate.

### Context
An event has two ways to register, chosen by how it is set up:
- **Ticketed** (a Zoom link, or a ticket product): `ticket_admissions`, with personal Zoom links and join and leave data (ADR-017, ADR-019).
- **Everything else** (free events, member Attend, approved role holders, share-link guests): `guest_registrations`.

The two never meet:
- The calendar's Registrations tab, My invites and the invites PDF read only `guest_registrations`, so Zoom registrants never appear in them.
- The ticket path drops share-link credit: `TicketRegister` never receives `?share=`.
- Every feature that touches registrations (reminders, cancellation notices, capacity, Google sync) is written twice or works for one side only.

The invite journey the invites page is meant to show is not recorded:
- "Attended" is stamped when the join page loads (`app/events/[eventId]/join/page.tsx`). That is a GET, so a mail scanner or link preview counts as attendance, and "clicked" and "took part" are one signal.
- Only sent or failed is known about an email. There is no delivery or bounce data, because nothing receives Resend's events.
- `guest_registration_status` holds only `pending` and `confirmed`. Attended and cancelled are worked out in two copies of the same code (`lib/invites.ts`, `lib/server/event-shares.ts`).
- The Zoom webhook keeps only the first join and the last leave, so time in the session is unknown.

The owner wants one experience whether an event is free or paid.

### Decision
**1. One registration model.**
- Every registration is a ticket admission (`ticket_admissions`, through a pass).
- A free event registers through a €0 `free_registration` product, created inside the locked registration transaction when the event has none (the way ADR-020 creates the €5 product on link).
- Member Attend, role approval, share-link guests and walk-ins all write admissions.
- An online event with a plain meeting URL and no linked webinar gets an admission that is active at once, with that URL as its join link and no Zoom registrant.
- `guest_registrations` becomes read-only after a backfill, then is dropped.

**2. One journey, with six stages and the same names everywhere** (calendar popup, admin event hub, My invites, PDF):

| # | Stage | Recorded by |
|---|---|---|
| 1 | Link sent | `event_share_links` (per link: who opens a link is not known until they register) |
| 2 | Registered | the admission |
| 3 | Email received | Resend `email.delivered` on the registration email's log row |
| 4 | Clicked join | `join_clicked_at`, set by the Join button (a POST) |
| 5 | In the meeting | Zoom `participant_joined`, or door check-in (`checked_in_at`) |
| 6 | Participated | online: total minutes from Zoom's post-event participants report reach the threshold; in person: a check-in |

- **Side exits:** cancelled (by the person, an admin, or event cancellation), link revoked, email bounced, Zoom registration failed. An exit keeps the last stage reached, so a funnel never loses history.
- **"No email received"** = a bounce, or no delivery 10 minutes after sending. Amended 2612-DEV-923: the second half counts only while the Resend webhook is known to arrive; otherwise the exit is `email_unknown`.
- **Participated** = at least 15 minutes in total, or half the event when it is shorter than 30 minutes.

**3. Only deliberate actions and first-hand sources write a stage.**
- Loading a page writes nothing.
- Email truth comes from Resend's webhook (`delivered`, `bounced`, `complained`), matched by `resend_id` to `notification_delivery_log`. Opens are ignored, because mail apps open messages by themselves. Resend link tracking stays off, so join URLs are never rewritten.
- The live "in the meeting" state comes from the Zoom webhook. The final participation figure comes from the participants report, read by a scheduled job after the session (ADR-018), so a missed or repeated webhook cannot change it.

**4. One read model.**
- One SECURITY DEFINER function, `event_journey(event, viewer)`, returns one row per person with every timestamp and the computed stage and exit. The stage rule lives only here.
- It keeps today's tiering: admin sees everyone; core sees its inclusive downline (through `ticket_passes.holder_profile_id`, or the member who shared the link); a member sees their own rows and their guests.
- Member email addresses are shown to admins only, keeping the rule `guest_registrations` enforces today with a CHECK.

**5. Order of work.**
1. Signals.
2. The read model, reading both tables during the move.
3. Screens built on it.
4. Writers moved to admissions one entry point at a time.
5. Backfill and freeze.

The screens never change while the data underneath moves, and if the move stalls the unified experience already exists.

### Alternatives considered
- **Keep two tables, unify the screens only.** Faster, but every later feature (reminders, refunds, capacity, a new stage) would still be built twice, and the two derivations already drift. Rejected by the owner.
- **Email open and click tracking from Resend.** Opens fire without the person; tracked clicks rewrite links and fire on scanners. Neither is evidence a person acted.
- **A table of every Zoom join and leave.** It would duplicate what the participants report gives after the session. The live state needs only the existing `attended_online_at` and `zoom_left_at`. *Amended (2612-DEV-936, §7d):* report rows that match no admission are kept in `zoom_unmatched_participants`, one row per person, because dropping them undercounted attendance. That table is not a join/leave log: it holds summed minutes, is admin-only, and is deleted 90 days after the event.

### Consequences
**Benefits:**
- Free and paid events register, email, join and report the same way.
- Door check-in and personal Zoom links work for every event, not only ticketed ones.
- A stage is a fact with a timestamp, never a guess from a page view.

**Risks:**
- The move touches reminders, cancellations, role approval, capacity and Google sync, which run on live member data.
- A free registration now creates a pass, which brings a code and a QR the person did not need before.
- Admissions store member email addresses that `guest_registrations` never held.
- Magic links already sent (`/join?token=…`) point at rows that stop being written.
- Zoom's participants report needs a report scope the app has not been shown to hold (ADR-017 question 12). Join and leave webhooks are themselves untested against a live session (question 11).

**Mitigations:**
- One writer per PR, each with its e2e specs. During the move, reminders and notifications read both tables. The backfill comes last and maps the old `attended_at` to `join_clicked_at`, never to participation.
- The free pass is never shown as a ticket to buy. Its email is the same join email every attendee gets.
- `event_journey` hides member emails from non-admins.
- Backfilled admissions carry the old token, so links already sent keep working until the event ends.
- The report job is built and proven on DEV before it is scheduled, the same rule as `tickets-release-left`. Without the scope, "participated" falls back to "joined" and the hub says so.
- Both new webhook endpoints (Resend, Zoom) are configured per environment, and their secrets are set in the matching Vercel scope (#787).
**Amendment (2026-12-07, 2612-DEV-1020):** a free place (its pass comes from a `free_registration` product) is not locked to its first device. Join on another device opens the meeting without a one-time code and without moving the claim, so the first device keeps My place and Interested in joining. Free events are lead generation and cost nothing, so the code was friction with nothing to protect; Zoom's `allow_multiple_devices: false` still allows one device at a time. Paid and code places keep the lock. Registering again with the same address shows a free online place on screen instead of only emailing it (2612-DEV-1022): whoever types a registered address can join as that person, accepted for free events for the same reason.

---

## ADR-023 — Zoom Is the Source for Webinar Events

**Date:** 2026-12-01
**Status:** Accepted. Built in steps (ZOOM-APP-PLAN Z1–Z3); 2612-DEV-972 is the first.

### Context
The portal registered people with Zoom, but heard about webinars only from a daily check at 05:15 Sofia time and from Google Calendar. Zoom's calendar integration copies every webinar into the Google Calendar the portal syncs. That copy:
- became a portal event of its own when the webinar was not imported;
- did not follow renames made in Zoom;
- carried Zoom's host start link (`zoom.us/s/<id>?pwd=…`), which the portal showed to everyone.

The owner wants the flow to be portal ↔ Zoom, with Zoom → Google Calendar on Zoom's side only.

### Decision
1. **Zoom's webhook drives webinar changes.** `/api/webhooks/zoom` accepts `webinar.created`, `webinar.updated` and `webinar.deleted`.
   - A linked webinar is re-read at once, through the same import as the daily check.
   - A linked webinar deleted in Zoom keeps its events, because people may hold places, and admins are told.
   - An unlinked webinar refreshes its Needs attention entry.
   - The webhook answers Zoom at once and works in `after()`. The daily check stays as the safety net for missed deliveries.
2. **Importing stays an admin's tap** (owner, 01.12). Nothing imports itself: the account may host webinars not meant for the portal.
3. **The portal sets the Zoom settings it needs** (Z2). On import it switches the webinar to registration required, manual approval and, for a recurring one, registration per session, instead of refusing it.
4. **A Google Calendar entry that points at a Zoom webinar is not an event of its own** (Z3). Once the webinar is imported the Google copy is absorbed (as today) and later syncs skip it. A `zoom.us/s/` host link is never shown to anyone but admins.
5. **People register on the portal.** Calendar entries and portal pages send people to the portal's Register button, not to Zoom's registration page, because a registration made on Zoom's page carries no share credit, reminders or journey stages.

### Consequences
- The Zoom app needs the event subscriptions *Webinar created*, *Webinar updated* and *Webinar deleted* on the existing endpoint. Without them nothing breaks: the daily check still runs.
- Re-delivery is harmless. Every step converges on Zoom's current state: re-read, upsert, or delete.
- In DEV, `ZOOM_ALLOWED_EVENT_IDS` still limits which webinars the portal reads. An event for any other webinar is logged and ignored.

---

## ADR-024 — /bp, the Permanent Business Preview Link

**Date:** 2026-12-07
**Status:** Accepted; built in #1025–#1030 (the production Zoom series link for #1025 is the owner's step)

### Context
Monday's Business Preview is for new people: it is lead generation. Tickets are not on sale (Stripe is not wired), and the ticket flow was too heavy for a first visit. Each member's invite link was tied to one event, so nothing could be printed, posted or forwarded for good. Failures before registration reached only the server log, which Vercel keeps for an hour. The owner wants one permanent link for everyone, every step tracked, and a returning lead to be visible.

### Decision
1. **Monday is free, permanently.** The Monday Business Preview is one recurring Zoom webinar, linked as series `monday`, whose `free_registration` product covers every session (#1025). ADR-020 adds no €5 product because the series already has one.
2. **`/bp` is permanent and public** (#1026). It opens the current Monday session until that session ends, then the next one; a cancelled Monday is skipped. The form is name and email, which is what gives each person their own Zoom link and so attendance. The language follows the site's language setting.
3. **Capacity 100, shown without numbers:** open below 30 registrations, filling up from 30 to 99, full at 100.
4. **Rate limits on `/bp`:** no per-link cap; a few registrations per hour per device. Capacity is the overall cap.
5. **A lead is a person, keyed by email** (#1027). Each member has one permanent personal link, `/bp?s=<code>`; plain `/bp` is direct.
6. **The first member wins, for good.** At registration the lead owner is the earliest member link the portal can tie to the person: the same device's steps that day, or the lead's existing owner. It never changes by itself; an admin can reassign it, and the change is audited. The owner gets the registered and attended emails for every later Monday, whichever link the person came back through. Other members who invited the same person get nothing; admins see them as "also invited by".
7. **Three layers of identity** (#1028):
   - *before registration:* the existing anonymous daily hash (2612-DEV-921), no cookie;
   - *from registration:* a long-lived device cookie, announced by a short note under the form. Set only from registration, so no consent banner is needed;
   - *across devices:* the email.

   At registration, the day's anonymous steps from that device are joined to the lead.
8. **Every step is logged**: opened (page beacon, so link previews don't count), form started, submitted and its result (new, returning, refused with its reason), Zoom registration, email delivery, reminder, Join pressed, in the meeting, minutes, and page errors. Only admins see the log. It is kept until an admin purges it, with no automatic roll-up.
9. **Return leads are visible** (#1029): to admins as a badge and a timeline, to the lead owner in My invites and in the registered email, and to the guest on a remembered device ("Welcome back", one tap).
10. **One reminder email**, an hour before the start (#1030). No other follow-up: interested guests are followed up offline by their lead owner.

### Consequences
**Benefits:**
- One link to print, post and forward, which never expires.
- Every drop-off and failure has a reason an admin can read, not a one-hour log line.
- A member keeps credit for the people they brought, across Mondays.

**Risks:**
- This amends 2612-DEV-921's rule that nobody is recognised across days: a registered lead now is.
- Credit is lost when someone opens a member's link one day and registers on another day without it (no cookie before registration).
- A second email address makes a second lead.
- Anyone who types a registered address on a free event joins as that person (2612-DEV-1022, ADR-022 amendment).

**Mitigations:**
- The cookie and the log start only at registration, announced under the form; the privacy notice gets a line; `anonymisePerson` covers leads; an admin can purge the log.
- Admins can reassign an owner and merge two leads.
- Zoom's `allow_multiple_devices: false` keeps a place to one device at a time.

---

## ADR-025 — One Look for Every Email, and Wording Kept Apart From It

**Date:** 2026-12-16
**Status:** Accepted; the design and the Admin preview are built (2612-DEV-1060), the emails move over group by group: tickets, joining and event changes (2612-DEV-1063) and event reminders (2612-DEV-1064) are live

### Context
Twenty emails were written one at a time. Each template carries its own colours, layout and wording: red is used for labels and decoration, some emails are English only, some print both languages one after the other, and nobody could see an email without triggering it.

### Decision
1. **An email is data.** `lib/email/messages/` has one function per email, taking a language and the facts and returning an `EmailMessage`: subject, heading, event, facts, text, one action, footer. No markup.
2. **One view draws them all.** `EmailMessageView` is the only place with colours and layout. A new email is a new function, never a new template.
3. **One language per email**: the one the person used on the site, Bulgarian when it is unknown. `inLang(lang)(bg, en)` takes both texts at once, so neither can be left out. Event and trip titles, addresses, role labels and an admin's reason exist once and appear as typed.
4. **Red is for bad news only**: cancelled, declined, not approved, the reason for it, a document with 30 days or less, a problem an admin must fix. Never a button, a link or a heading. `messages.test.ts` checks every email.
5. **A button only when there is something to do**; otherwise a plain link. One of the two, never both.
6. **Every version is in `samples.ts`**, which feeds both the tests and Admin > Settings > Email preview. From there an admin can send any of them to a real inbox, marked as a test (`email_test`, 2612-DEV-1070), or the whole set in one click. A whole set stops at 60 of the 100 emails a day Resend's free plan allows, so real emails still go out (2612-DEV-1072). `e2e/admin-email-preview-auth.spec.ts` goes through every email in both languages at 390px and fails on cut-off text, weak contrast, text under 13px or an image without a description.

### Consequences
- Each group moves in its own issue. Until the last one has moved, both systems exist. The issue that moves a group deletes the templates it replaces.
- **The facts decide the wording, not the template.** A ticket email shows the code and button only when the event can be joined online, the QR code only when it has a room, "non-refundable" only when somebody paid, and "valid through" only when the ticket outlives the event. `lib/server/email-event.ts` is the one place that turns an event row into what an email says about it; it never passes on a meeting link, also not one typed into the location.
- The language is kept per email address in `email_languages` (2612-DEV-1062), because guests, buyers and members are all reached by address. It is written by the person's own request (registering, buying, using the site signed in), never by an admin. English that nobody chose, which every new browser starts with, only fills a gap and never replaces a stored language. No row means Bulgarian. `lib/server/email-language.ts` is the only reader and writer.
- **An edge function sends no designed email.** Deno cannot import the portal's templates, and a second copy would drift, so reminders moved to the portal job `event-reminders` (ADR-018, 2612-DEV-1064). Document expiry still goes out from `deliver-email-notifications` with its own HTML and moves the same way with the membership emails.

---

## ADR-026 — The Admin Menu: Sections, Sub-menus and a To-do Home

**Date:** 2026-12-18
**Status:** Accepted; the menu and Home are built (2612-DEV-1074), and the event page has its tabs (2612-DEV-1076)

### Context
The admin menu was twelve items in one row. It mixed actions with things ("Approval Hub" next to "Members"), some names said little ("Items", "Business Preview" with no hint it is the Monday event), half the Bulgarian labels were English, and `/admin` opened the approvals page. One Tuesday's work was spread over Calendar, the event page, Tickets, Door and Statistics. Three layouts were compared: a grouped side menu, a few sections whose things open with tabs (the pattern of event tools such as Eventbrite and Luma), and a menu made of to-do lists. The second was chosen, with the to-do list as its Home.

### Decision
1. **Sections are nouns**: what a page is about. Home, Events, Trips, People, Money, Website; Settings and the way back to the portal sit apart. Verbs ("approve", "check") are not menu items: they are lines on Home.
2. **Every page belongs to one section** (`ADMIN_SECTIONS` in `lib/nav.ts`). A section with more than one page shows its pages as a sub-menu under the bar. The sub-menu is links, not tabs: tabs stay for views inside a page.
3. **Home (`/admin`) is the to-do list**: the next event with its places taken and the door list, then one line per kind of waiting work, each linking to the page where it is done. `lib/server/admin-todo.ts` counts; the pages stay the source of the detail. Home's count is the badge on Home in the menu.
4. **On a phone the sections are a bar at the bottom**: Home, Events, Trips, People, and More for the rest. On a computer they are the top bar.
5. **Addresses do not change.** Only where a page sits in the menu and what it is called.

### Consequences
- A new admin page is added to one section in `lib/nav.ts`; `ADMIN_NAV` (every page, Home first) is derived from it and is what the 390px e2e sweep walks.
- A new kind of waiting work is added to `TODO_HREF` in `lib/server/admin-todo.ts`, so it shows on Home instead of growing the menu.
- **The event page has tabs** (2612-DEV-1076): Overview (places, the event's row of the statistics, the invite funnel, cancelling its tickets), People (the list, each person's journey and ticket actions, exports, unmatched Zoom participants), Door (on the day the door has it), Reminders. `?tab=` opens one. Tickets get no tab: each ticket is a person in People. Edit opens the calendar's form for the event (`/admin/calendar?edit=<id>`) and returns to the event page.
- The Tickets, Door and Statistics pages stay under Events for what spans events: passes and orders for a whole series, choosing among today's doors, and totals over weeks.
