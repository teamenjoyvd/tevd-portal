# FLOWS.md — Component Flows (C4 L3)
> tevd-portal · Last updated: 2026-07-06
> Scope: Ambiguous zones only. Simple CRUD with no branching logic is not documented here.
> Tooling: Mermaid state and sequence diagrams.

---

## Index

1. [Auth & Role Sync](#1-auth--role-sync)
2. [Registration State Machine](#2-registration-state-machine)
3. [Payment Lifecycle](#3-payment-lifecycle)
4. [LOS Tree Propagation](#4-los-tree-propagation)
5. [Vital Signs](#5-vital-signs)

> For the exhaustive current-state system map (every route, trigger, cron job, and email path — not just ambiguous zones), see [`docs/architecture/SYSTEM-MAP.mermaid`](./SYSTEM-MAP.mermaid).

A flow is added here when a ticket produces ambiguity about state transitions, ownership boundaries, or sequencing. If a feature idea touches one of these flows, the flow diagram must be verified (and updated if it changes) before the ticket is executed.

---

## 1. Auth & Role Sync

### Problem this documents
Clerk owns the session. Supabase owns the profile. RLS policies read the Clerk JWT. This means two systems must agree on `role` at all times — and the sync is manual, not automatic.

### Clerk Webhook → Profile Creation

When a new user signs up via Clerk, a `user.created` webhook fires to `/api/webhooks/clerk`. This is the only place a `profiles` row is created for a new user.

```mermaid
sequenceDiagram
    participant U as User (Browser)
    participant C as Clerk
    participant W as /api/webhooks/clerk
    participant S as Supabase

    U->>C: Sign up
    C->>C: Create user (role = undefined in metadata)
    C->>W: POST user.created webhook
    W->>W: Verify svix signature (CLERK_WEBHOOK_SECRET)
    W->>S: INSERT profiles (clerk_id, role='guest')
    W-->>C: 200 OK
    Note over S: New profile has role='guest'.<br/>Clerk publicMetadata has no role yet.<br/>RLS treats missing role as guest.
```

### Role Promotion

Role promotion happens through three admin routes. Every promotion is a two-write synchronous operation: Supabase first, then Clerk. If the Clerk write fails, the Supabase write is not rolled back — this is a known gap. Re-login by the user will re-read Clerk metadata, but Supabase will already have the new role. (An Inngest-based durable approve path with retry + reconciliation was added in #310 and removed again in #322 "Rip out Inngest" — do not re-document it as current.)

```mermaid
sequenceDiagram
    participant A as Admin (Browser)
    participant R as API Route
    participant S as Supabase profiles
    participant C as Clerk

    A->>R: Approve verification / promote role
    R->>S: UPDATE profiles SET role = 'member' WHERE clerk_id = X
    R->>C: updateUserMetadata(clerkId, { publicMetadata: { role: 'member' } })
    C-->>R: OK
    R-->>A: 200

    Note over S,C: Both must be written.<br/>Routes: /api/admin/verify,<br/>/api/admin/members/verify/[id],<br/>/api/admin/members/[id] PATCH
```

### RLS Auth Flow

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Next.js API Route
    participant S as Supabase (RLS)

    B->>N: Request (with Clerk session cookie)
    N->>N: await auth() → { userId }
    N->>N: createServiceClient() — service role bypasses RLS
    N->>S: Query with service role
    S-->>N: Data (no RLS applied — service role)
    N->>N: Apply business-layer access check (role from profile)
    N-->>B: Response

    Note over N,S: All server DB access uses service role — RLS is never evaluated on server routes.<br/>Access control is TypeScript in the route handler.<br/>RLS policies exist as defence-in-depth only, protecting against hypothetical direct DB access.<br/>They are not the primary enforcement mechanism.<br/>Never disable RLS to fix a bug — fix the policy or the route logic.
```

**Invariant:** The application never uses the anon key or a JWT Supabase client on the server. All server DB access is service role. RLS policies exist as a defence-in-depth layer, not the primary access control mechanism on the server.

---

## 2. Registration State Machine

### States

```mermaid
stateDiagram-v2
    [*] --> pending : Member submits registration
    pending --> approved : Admin approves
    pending --> denied : Admin denies
    pending --> cancelled : Member cancels (cancelled_at set)
    approved --> cancelled : Admin cancels (cancelled_at set)

    note right of cancelled
        No 'cancelled' status value exists.
        Cancelled signal = cancelled_at IS NOT NULL.
        Status field remains at its last value.
    end note

    note right of denied
        Denied member can re-register.
        RegisterButton shown when no registration
        OR status = 'denied'.
    end note
```

### Rules
- A member with `status = 'pending'` or `status = 'approved'` cannot register again for the same trip.
- A member with `status = 'denied'` OR no registration can register (RegisterButton is shown).
- Only `status = 'approved'` members see the "View Trip Details" button → `/trips/[id]`.
- Cancel routes: member → `POST /api/profile/trips/[id]/cancel`; admin → `POST /api/admin/trips/registrations/[id]/cancel`. Both set `cancelled_at`. 409 if already cancelled.
- `trip_registrations` has no `cancelled` enum value. Do not add one without a migration that also handles the cancelled_at signal.

### Event registration and the invite journey (ADR-022, epic #883)
**Target state; built one PR at a time.** Until a step lands, the "Today" column is what runs.

Every registration, free or paid, is a ticket admission. Each person moves through six stages:

```mermaid
stateDiagram-v2
    direction LR
    [*] --> LinkSent : member shares a link
    [*] --> Registered : registers without a link (member Attend, walk-in, role approval)
    LinkSent --> Registered : registers (admission created)
    Registered --> EmailReceived : Resend email.delivered
    EmailReceived --> ClickedJoin : presses Join (POST)
    Registered --> ClickedJoin : presses Join before the delivery event arrives
    ClickedJoin --> InMeeting : Zoom participant_joined
    Registered --> InMeeting : door check-in / walk-in
    InMeeting --> Participated : report minutes ≥ threshold, or in-person check-in

    Registered --> Exit
    EmailReceived --> Exit
    ClickedJoin --> Exit
    note right of Exit
        Side exits keep the last stage reached:
        cancelled (self / admin / event), link revoked,
        email bounced, Zoom registration failed.
    end note
```

| Stage | Target source | Today |
|---|---|---|
| Link sent | `event_share_links` (per link) | Same. Opens come from `share_link_visits` (2612-DEV-921); registrations through a link are admissions and orders carrying its `share_link_id` (`click_count` was dropped in 2612-DEV-948) |
| Registered | the admission | `ticket_admissions`, the only place a registration lives (2612-DEV-926); the old `guest_registrations` table was frozen in 2612-DEV-934 and dropped in 2612-DEV-948 |
| Email received | `notification_delivery_log.delivered_at` from the Resend webhook | Unknown: only sent or failed is logged |
| Clicked join | `join_clicked_at`, set by the Join button | Built (#885): guests' Join button and the ticket `joinAdmission` stamp it once; loading the page writes nothing |
| In the meeting | `attended_online_at` (Zoom webhook: the webinar's event nearest the join time, then the registrant id, else the email, 2612-DEV-1047) or `checked_in_at` (door) | Ticket admissions only; never shown on the invites page |
| Participated | `participated_minutes` from Zoom's participants report (job), or a check-in | Not recorded; "attended" stands in for it |

**Rules**
- The stage is computed in one place, `event_journey(event, viewer)`. The UI never computes a stage, and no page load writes one. **Built (2611-DEV-896):** the calendar Registrations tab, My invites, its CSV and PDF read it. The Registrations tab shows each stage or exit, filters by online, in person and needs attention, and gives admins Try Zoom again, Change email and Revoke on ticket rows (2611-DEV-899). My invites shows a funnel per link and, before the event, who needs a nudge; its filter, CSV and PDF use the stages (2611-DEV-900). Only the dashboard tile still counts the old statuses. The admin event hub, `/admin/calendar/[id]` (2611-DEV-902), shows the same rows with counts against capacity, search and each person's journey; the popup, the admin calendar drawer and /admin/tickets sessions link to it, mapped by `legacyStatus` in `lib/journey.ts`: cancelled (exit cancelled or revoked), attended (in the meeting or participated), pending (any other exit), confirmed (the rest). `attended_at` on those screens is now the first time in the meeting.
- **The attendee's own place (2611-DEV-903).** `event_journey` now reads from `journey_rows(event)`, the unfiltered, unmasked core (service role only), and applies the viewer's tier and member-email masking on top. The join page calls `journey_rows` for the places this device holds and shows each one's stage and a masked address, with Send it again (`mayEmail` limit), Fix my email (online, before the start) and I can't come (revoke). All three server actions in `lib/actions/tickets.ts` check the device cookie, never only the link. Fixing the email uses the same Zoom cancel-and-re-register path as an admin's correction (`correctAdmissionEmail`), but within the attendee's two Zoom attempts, and keeps the place on the device that asked. Admins correct an online admission's email at `/api/admin/tickets/admissions/[id]/email`.
- **Admissions can hold every registration (2611-DEV-906, step 4a).** `register_free_admission` takes in-person and role places on any event, creating the event's free product when it has no ticket product at all. An online event with no Zoom webinar admits at once with its meeting URL. One in-person seat count covers both tables (`in_person_seats_taken`). `ticket_admissions.cancelled_at`/`cancelled_by` record when and by whom a place ended; journey rows read it. No writer has moved yet; the event drawer's seat and price fields come with the register page (4b).
- **Switching between online and in person (2612-DEV-958).** The attendee moves their own place, before the start, when the event offers both modes: online to in person from the device that holds the place; in person to online for a signed-in member's own place (a guest's in-person place has no page to hold it on yet). Same row, so share credit and stage timestamps stay. `switch_admission_mode` checks the target mode's capacity and the one-online-place-per-address rule. The old mode stays until Zoom answers: to online, the database checks, Zoom registers, then the switch is written (a refusal then cancels the new registrant); to in person, the switch takes the seat, then Zoom cancels the old registrant (a refusal puts the row back online with its old link). The new link or ticket is emailed. Code: `lib/server/tickets/switch-mode.ts`.
- **Reminders for admissions (2611-DEV-907).** A trigger on `ticket_admissions` queues the 1-hour and 15-minute reminders (`notification_queue.admission_id`), for places booked ahead only (never a door admission) and never in the past. Recipient: the attendee's address, else the pass holder's, else the holder's contact address. Moving the event or turning reminders off and on follows by event. The portal job `event-reminders` (`lib/server/event-reminders.ts`, pg_cron every minute while one is due, 40 per run at two a second; 2612-DEV-1064) claims them with `claim_due_reminders` and sends each in the reader's language. Online: a Join button to the portal's join page (`/events/<id>/join?a=<admission>`, never a Zoom link). In person: the address and the QR code. It sends nothing for a cancelled or finished event, a revoked place, a void ticket, an address that bounced or a reminder already logged as sent; a failure is retried up to three times, and a row left claimed by a run that died is taken again after 5 minutes. The log row carries `admission_id`, so the Resend webhook lands on the person, and `queue_id`, so Retry in the email log works. `claim_due_notifications` leaves reminders alone: the edge function `deliver-email-notifications` sends only document expiry. DEV has no `app_base_url` in Vault, so no reminder leaves there unless the job is called by hand. A place in the Monday series gets only the 1-hour one (ADR-024, 2612-DEV-1030).
- **Door and attention (2611-DEV-905).** The door search shows each matching pass's stage for the event (one `journey_rows` read per search; a place still in play wins over one that ended). The admin calendar's Needs attention also lists events starting from three hours ago to two weeks ahead that have people with no email received, a failed Zoom registration, or (within a day of the start, since every event has default roles) role slots with no approved holder, each linking to its hub.
- **One stage view (2612-DEV-937).** The stage and exit logic lives in `private.journey_rows_all`, one row per admission across every event; `journey_rows(event)` is a filter over it, so stats and exports count with the same definition as every screen. The view is in the `private` schema and revoked from every client role: only the guarded SECURITY DEFINER functions read it. It also carries `order_id` and `revenue_cents`: a paid order's net (total less refunds) spread evenly over every entry it bought, so a pack of 4 used twice earns 2 × price ÷ 4 and the rest is prepaid. A cancelled or waitlisted place, a comp pass and a free place earn 0.
- **One funnel (2612-DEV-938).** `journeyFunnel` in `lib/journey.ts` is the only funnel: opened the link (unique visitors, `countVisits`) → registered → email received → clicked join → in the meeting → participated, each with the share of the step before that went on. My invites (each link's card, the dashboard tile, the PDF) and the admin event hub's "Invite links" card use it; the hub counts only people who came through a link, led by the visitors of every link for the event. Visit rows older than 13 months are rolled up daily (`private.rollup_share_link_visits`, cron `share-visits-rollup`) into one row per link and day (`visitor_hash = 'day'`, no profile, `visitors` = that day's distinct visitors); a member seen on two old days then counts twice.
- **Hub export (2612-DEV-939).** The event hub's Export CSV buttons call `/api/admin/calendar/[id]/export?sheet=people|sharers|unmatched` (admins only). People is one row per place from `hub_export_rows`, which reads `private.journey_rows_all` (same stages and revenue as the screens) plus product, order total and refund, check-in and who cancelled. Sharers is each link's `journeyFunnel` (opens, visitors, registered, in the meeting, participated, with rates). Unmatched lists Zoom's report rows no place matched, with their decision. Every file goes through `lib/csv.ts`.
- **Statistics (2612-DEV-940).** `/admin/stats` (admins) reads `attendance_stats(from, to)`: one row per event that has places or invite links, from `private.journey_rows_all` and `share_link_visits` — registered (not cancelled, revoked or waiting), online, in person, in the meeting, participated, no-shows (registered, never in the meeting, only once the event is over), revenue, link visitors, and the Europe/Sofia week (from Monday). The page and its CSV group those rows by series or week in `lib/stats.ts`, so a week or a series is always the sum of its events and rates come from summed counts. `sharer_stats` gives the leaderboard (visitors → registered → participated) and `prepaid_pack_cents` what paid pack entries still hold. All three are service role only; `/api/admin/stats` checks the caller is an admin.
- "No email received" = bounced, or no delivery 10 minutes after the send while delivery tracking works (some Resend delivery or bounce event in the last 24 hours, `email_tracking_ok()`); otherwise "Email unknown" and a Needs attention warning (2612-DEV-923). Minutes carry their source: Zoom report, or estimated from join and leave. Participated = at least 15 minutes in total, or half the event when it is shorter than 30 minutes.
- Visibility is unchanged: admin sees all; core sees its inclusive downline; a member sees their own rows and their share-link guests. Member emails are shown to admins only.
- The sharer is told at real stages only: registered (guest form, free ticket, or the first fulfilment of a paid order through the link) and arrived (first Zoom join, a door redemption or a door purchase; for a non-Zoom guest event, the Join press). A ticket's link is its own `share_link_id`, else its order's (#893).
- **Interested in joining (2607-DEV-593).** From the event's start to its end, the join page offers "Interested in joining the club?" on a place held on this device that came through a share link (the device cookie expires at the end, so the window and the proof of the device match). Pressing it stamps `ticket_admissions.join_interest_at` once and emails the sharer (`share_guest_interested`, in the network category, so the sharer's own email switch and the admin toggle apply). It is a signal beside the five stages, not a stage: `journey_rows` and `event_journey` carry it as a last column, My invites marks the guest "Wants to join", and the admin hub's person timeline lists it. Becoming a member still needs ABO verification through a sponsor; nothing here changes a role. Code: `expressJoinInterest` in `lib/actions/tickets.ts`, `app/events/[eventId]/join/components/JoinInterest.tsx`.
- Online without Zoom (a plain meeting URL): the admission is active at once and tracking ends at "Clicked join". Screens say so instead of showing an empty stage.
- **Every writer is on admissions (2612-DEV-926).** An event open for registration (`allow_guest_registration`) always takes the ticket flow (`isTicketedEvent`), so `/events/[id]/register` is the ticket form for everyone; a signed-in member's name and verified address fill it and are locked. One server function, `placeFree` (`lib/server/tickets/free-registration.ts`), registers from the form and from the member's one tap:
  - **How to attend.** Online when the event has Zoom or a meeting URL, in person when it has a location or a seat limit; both: the form asks, online first. An in-person place gets the ticket email with its QR code for the door, not a join link, and nothing to join.
  - **One-tap Join for members.** In the calendar popup a member's Join registers them (`POST /api/events/[id]/attend`) and opens `/events/[id]/join`, where pressing Join enters the meeting. The meeting URL itself is never sent to the popup or a calendar entry: Add to calendar carries the join page. A signed-in member finds their own online place on the join page from any device; pressing Join there claims the device, or asks for a one-time code. Can't attend revokes the place (Zoom registrant cancelled).
  - **Who can be invited (2612-DEV-1082).** Share event and QR code show, and `POST /api/profile/event-shares` makes a link, when guest registration is on or the event takes free registrations (`isShareable`, `lib/events/shareable.ts`). Zoom sessions are imported with `allow_guest_registration` off, so a free one is shareable through its product; a paid one needs the flag.
  - **Request a place.** When the event is full the form offers Request a place: an admission with status `waitlisted`, which takes no seat and shows as the exit "Waiting for a place". In the event hub an admin can Let in (`admit_waitlisted`, past capacity if need be; then Zoom and the usual email) or decline it with Revoke.
  - **Roles.** Approving a role admits the holder (`admitted_via = 'role'`, no seat). Giving the role up, or an admin revoking it, revokes that place; a place the holder registered for themselves stays.
  - **Seat limit.** The event drawer's In-person seats field is `calendar_events.in_person_capacity`, the limit `ticket_admit` enforces (2612-DEV-946 copied any old `guest_capacity` into it; 2612-DEV-948 dropped that column).
  - The old guest form, member panel and their server actions were deleted in 2612-DEV-946. `guest_registrations` was frozen in 2612-DEV-934 and dropped in 2612-DEV-948, with its triggers, `get_event_registrations_for_viewer`, `increment_share_link_click`, `click_count` and `guest_capacity`. The join page answers an old `?token=` link with "link not valid". `notification_queue.registration_id` and `notification_delivery_log.registration_id` followed in 2612-DEV-950; the `enqueue_notification` upsert index now keys on `admission_id IS NULL`. Opens are counted by the register page's beacon (2612-DEV-921).

### Event cancellation (epic #821)
One action, `cancel_event(id, source)` (source `admin`, `tickets` or `google`), for every place that ends an event.
- **Nobody attached** (`event_attachments`: no active registration, no pending or approved role request, no ticket product, door order, admission or covering series pass): the event is deleted.
- **Otherwise** it is cancelled: `cancelled_at`, `cancelled_source`, and `cancel_finalise_at` (now, or now + 30 min for Google, a grace period in which the event coming back undoes everything). It stays listed, marked, until it ends, unless an admin turns off Settings → System → "Show cancelled events to members and guests" (`settings.show_cancelled_events`, 2612-DEV-968): then members and guests no longer see it in listings, the home tile, the iCal feed or `/api/events/[id]`, while admins still do. Every write path refuses it.
- **Finalisation**: the `event-cancellations` job (`lib/server/event-cancellations.ts`, pg_cron every 5 min) runs the ticket consequences (`cancelSession`: passes +7 days, admissions revoked, Zoom cancelled), tells each attached person once, in their own language (recorded in `event_cancel_notices`, three tries per address), deletes the event's queued reminders and sets `cancel_finalised_at`. Ticketing's Cancel session runs the ticket consequences at once; the job skips them.
- **Restore**: `restore_event` (admin calendar "Restore"). Before finalisation nothing happened. After it the notices went out and the ticket consequences stand; `cancel_finalised_at` stays set.
- **Re-cancel** after such a restore is a new cancellation: `cancel_event` clears `cancel_finalised_at` and the old notices, and the job runs again.
- **Needs attention** (admin calendar, `lib/server/event-attention.ts`): a cancellation not finalised within an hour, or with an address that failed three times (Retry); an event restored after its notices (Mark handled); an active paid ticket for a cancelled one-off event, to refund in Stripe (`charge.refunded` voids the pass).

---

## 3. Payment Lifecycle

### Context
Trips and fees use no payment processor (event tickets do, see Ticket Purchase below). Those payments are manual records — either submitted by members with proof, or logged directly by admins. Approval is a dual-gate: `admin_status` AND `member_status` must both be `approved` for a payment to be considered green.

Payments are always linked to exactly one entity: a trip (`trip_id`) OR a payable item (`payable_item_id`). The DB enforces this via a check constraint (`num_nonnulls(trip_id, payable_item_id) = 1`).

### Dual-Approval State Machine

```mermaid
stateDiagram-v2
    [*] --> member_pending_admin_pending

    member_pending_admin_pending --> member_approved_admin_pending : Member submits\n(member_status=approved,\nlogged_by_admin=NULL)
    member_pending_admin_pending --> member_pending_admin_approved : Admin logs payment\n(admin_status=approved,\nlogged_by_admin=admin_id)

    member_approved_admin_pending --> GREEN : Admin approves\nmember submission
    member_approved_admin_pending --> member_approved_admin_rejected : Admin rejects

    member_pending_admin_approved --> GREEN : Member confirms\nadmin-logged payment
    member_pending_admin_approved --> member_rejected_admin_approved : Member disputes

    GREEN : Both approved\n(admin_status=approved\nmember_status=approved)
```

### Member Submission Flow

```mermaid
sequenceDiagram
    participant M as Member (Browser)
    participant R as /api/payments (POST)
    participant S as Supabase payments

    M->>R: POST { trip_id | payable_item_id, amount, date, method, note, proof_url }
    R->>R: await auth() → userId → profileId
    R->>S: INSERT payments\n(member_status='approved',\nadmin_status='pending',\nlogged_by_admin=NULL)
    S-->>R: Created row
    R-->>M: 201

    Note over S: Admin must now approve to reach GREEN state.
```

### Admin Logging Flow

```mermaid
sequenceDiagram
    participant A as Admin (Browser)
    participant R as /api/admin/payments (POST)
    participant S as Supabase payments

    A->>R: POST { profile_id, trip_id | payable_item_id, amount, date, method, note }
    R->>R: await auth() → verify admin role
    R->>S: INSERT payments\n(admin_status='approved',\nmember_status='pending',\nlogged_by_admin=admin_profile_id)
    S-->>R: Created row
    R-->>A: 201

    Note over S: Member must confirm to reach GREEN state.<br/>Member sees this as a pending admin-logged entry.
```

### Admin Status Update

```mermaid
sequenceDiagram
    participant A as Admin
    participant R as /api/admin/payments/[id] (PATCH)
    participant S as Supabase payments

    A->>R: PATCH { admin_status: 'approved' | 'rejected', admin_note? }
    R->>S: UPDATE payments SET admin_status=..., admin_note=...
    S-->>R: Updated row
    R-->>A: 200
```

### Invariants
- `logged_by_admin IS NULL` → member-submitted. Member can update own admin-logged rows only.
- `logged_by_admin IS NOT NULL` → admin-logged. `admin_status` starts as `approved`.
- GREEN = `admin_status = 'approved' AND member_status = 'approved'`.
- Entity constraint is DB-enforced. API routes must pass exactly one of `trip_id` / `payable_item_id`.
- FK ambiguity: any PostgREST join from `payments` to `profiles` must use `profiles!profile_id(...)`.

---

### /bp, the permanent Business Preview link (ADR-024)
- **Page (2612-DEV-1026):** `app/bp/page.tsx`, public. `resolveBpSession` (`lib/server/bp/session.ts`) opens the series `monday` session that has not ended, earliest first, skipping a cancelled one; none (or one whose flow is not free) shows "next date coming soon", never an error. Capacity shows as open (below 30 online places), filling up (30 and over) or full (at the session's `online_capacity`, else 100), never a count; `ticket_admit` enforces the capacity (`TK008`). Language follows the site's cookie. After registering, the page shows Join and the guest's personal join link with a Copy button (2612-DEV-1042, on every free online registration): the join page the email also carries (`lib/join-link.ts`), never the raw Zoom URL. `registerBp` returns the session it registered, so the link is right even when the page was opened before the previous session ended.
- **Registering:** the shared register form in `bp` mode calls `registerBp`, which resolves the session on the server (never from the browser), registers online through the same path as `registerFree`, and spends a `bp-device` slot: 5 an hour per IP and browser, no per-link cap. A remembered device registers in one tap; a device holding a place sees its Join card.
- **Personal links and leads (2612-DEV-1027):** each member has one permanent `/bp?s=<code>` (`member_bp_links`, shown with a Copy button on My invites, `GET /api/profile/bp-link`). The page's beacon records an open (`record_bp_link_open` → `bp_link_opens`, keyed by the same daily visitor hash as `share_link_visits`; no cookie). On registering, `bp_claim_lead` makes or finds the `leads` row by normalised email: a member (signed in, or whose `contact_email` it is) is not a lead. The candidate owner is the earliest member link this device opened today, else the request's `?s=`; it becomes the owner only when the lead has none. First member wins for good: a return through another link or plain `/bp` never changes it, and every inviting member lands in `lead_invites`. Plain `/bp` alone is a `direct` lead with no owner until a member's link brings them. The owner's `event_share_links` row for that Monday (`share_method` `bp`) is made if missing and credited, so the usual registered and attended notices and My invites work. Attribution never blocks a registration. Only an admin changes an owner (`POST /api/admin/bp/leads/[id]/owner` → `bp_reassign_lead_owner`, audited in `lead_owner_changes`). A lead who becomes a member is marked (`member_profile_id`), not deleted; anonymising a person deletes their lead.
- **Journey log (2612-DEV-1028):** `bp_journey`, one row per step: opened, form started (`app/bp/components/BpJourney.tsx` → `POST /api/bp/step`, public, always 204, page steps only, errors by kind never text), submitted, result (`new`, `returning`, `member`, or `refused` with its code), Zoom (`ok`/`pending`), Join pressed, page error (`script`, `promise`, `offline`). All go through `bp_log_step` (service role). Before registration a step carries only the daily visitor hash; at registration `bp_attach_device` joins that device's anonymous steps of the day to the lead and returns a device id the server keeps in the `tevd_bp_device` cookie (httpOnly, 400 days), stated in the note under the form; later steps carry it. Emails, reminders, Join, time in the meeting and minutes are not copied: the timeline reads `notification_delivery_log` and `ticket_admissions`. Nothing rolls off on its own: an admin purges a person (deleting the lead cascades its log, devices and invites) or anonymous steps before a date.
- **Admin `/admin/bp` (2612-DEV-1028):** per Monday a funnel (opened, started, submitted, registered, Join, in the meeting, minutes; people, not page loads, `lib/bp-journey.ts`) and failures by reason with drill-down; the leads list with search; a person's timeline with owner change and purge (`app/api/admin/bp/**`, admins only).
- **Returning people (2612-DEV-1029):** `series_place_history` (service role or admin) lists a person's places across a series, matched case-blind by email; `lib/bp-return.ts` counts which time this is (live places only, one per Monday) and the last Monday they were in (`lib/server/bp/returns.ts`). Admins see "Returning, 3rd Monday · last attended … · lead of …" on the session's admissions (`/admin/tickets`); the inviting member sees "Back again (3rd time)" in My invites, and the registered email says the guest is back. A guest remembered on the device is greeted "Welcome back, <name>" on `/bp` and registers in one tap. A known lead who opens `/bp` without registering shows only in the admin timeline (the device cookie ties the open to them).
- **Browser tests** run their own series with `?series=e2e-…`, honoured only when the E2E dev server sets `BP_SERIES_PARAM` (`e2e/ticketing-bp.spec.ts`, `e2e/ticketing-bp-leads.spec.ts`). Attribution rules: `supabase/tests/leads.sql`.

### Ticket Purchase (ADR-019)
1. `/events/[id]/buy` → `POST /api/tickets/checkout`: `create_ticket_order` makes the `pending` order, then a Checkout Session whose id is stored on it. A single is for this evening, online or in the room, and its order holds that place while paying (2612-DEV-1078): the page offers only a way with a place left, and says sold out, with a link to the series' next evening, when none is. A pack holds nothing; a door purchase holds a room place.
2. Paid: the Stripe webhook and `/events/[id]/buy/return` both call `fulfillOrder` → `fulfill_ticket_order` issues the pass once. A single's pass keeps the place until it is used that evening; a room single's return page and email say to show the QR code at the door. A door order also uses one entry. On the event's day the return page's Join online goes on with that ticket in place, with no code to type (2612-DEV-1051); on another day it says when to join. The ticket email is in one language, the holder's, else the buyer's (`lib/server/email-language.ts`), and shows only the ways in the event has (2612-DEV-1063). It links to the join page of the evening it was bought for, or of the next session it covers when that evening is over, cancelled or unknown (a retry, a resend, an admin pass: `sessionForPass`); never a Zoom link, and never the code in the URL (2612-DEV-1055).
3. Full refund or dispute → pass `void`. The places taken with it on events that are not over are revoked and cancelled in Zoom, so the seat and the email are free again (2612-DEV-1053). Someone who already attended keeps the place and admins are told to remove them by hand; a Zoom refusal leaves the place revoked and in the admin's "still registered in Zoom" list. The holder's join page shows the ticket as "no longer valid", with no actions, and the server refuses every self-service change (2612-DEV-1051). Session expired, or 25 hours unpaid → order `expired`; a late payment still fulfils.

### Online Attendance of a Ticketed Event (ADR-017)
`getTicketFlow` picks the flow from the event's products. Pages and actions: `app/events/[eventId]/{register,join}`, `lib/actions/tickets.ts`.
1. **Free:** register → `register_free_admission` → Zoom. The registering device is claimed; the email carries the portal join link.
2. **Code:** code → holder and extra people → `redeem_pass_entries` → Zoom. The redeeming device is claimed for the holder only; each extra person gets the portal join link by email. The place card says a link was sent only when `notification_delivery_log` has one for that place, and the join page of an ended or cancelled evening links to the next session of its series (2612-DEV-1055).
3. **Join** (always a POST): the first device is claimed (random token in the `tkt_<admissionId>` cookie, its SHA-256 in `device_token_hash`). Another device needs a one-time code emailed to the admission's address, which moves the claim. A free place is the exception (2612-DEV-1020): another device joins with no code and the claim stays on the first. Registering again with the same address shows a free online place and its Join on screen (2612-DEV-1022); a paid, code or in-person place is only emailed, so typing someone's address reveals nothing. The Zoom link reaches a browser only here, and is never emailed.
4. **Jobs, every minute:** `tickets-heal-zoom` finishes `pending_zoom` rows and emails their portal link; `tickets-retry-email` re-sends unsent pass emails; `tickets-release-left` deletes the Zoom registration of people gone for 10 minutes; it is **not scheduled** until proven against live Zoom (back to `pending_zoom`; Join registers again, while an attempt remains). **Every 15 minutes:** `journey-finalize` settles each finished session's minutes per admission from Zoom's participants report (asked for `include_fields=registrant_id`, which Zoom otherwise leaves out), or from the webhook span when the report is refused (ADR-022). Report rows no admission claims (by registrant or email) are kept in `zoom_unmatched_participants`, one per person (2612-DEV-936); the event hub lists them, and an admin attaches each to a person (the minutes are added to that place), counts a walk-in, or ignores it, once, through `resolve_unmatched_participant`. Admin-only reads; `anonymisePerson` deletes a person's rows, and the language remembered for their address (`email_languages`, 2612-DEV-1062); `zoom-unmatched-purge` (daily 03:45 UTC) deletes them 90 days after the event. **Daily 05:00 UTC:** `admin-attention-digest` (2612-DEV-960) emails each admin with a contact address what the admin calendar's Needs attention list holds (tracking off, unfinished cancellations, people with no email or no Zoom registration, open roles, refunds owed, Zoom webinars to decide), each line linking to the event hub. It is built from `listEventAttention`, so the email and the page agree; nothing is sent when the list is empty. Template `admin_attention_digest`: the global email switch, its Settings toggle and each admin's preferences apply. Settings → email log shows each email's delivery (Delivered or Bounced, from the Resend webhook) and filters bounced ones.
5. **Monday is free (ADR-024, 2612-DEV-1025):** the recurring Monday Business Preview webinar is linked once as series `monday`, whose seeded `free_registration` product covers every session, so each new Monday registers free with no per-event change. ADR-020 adds no €5 product to a series that already has one, and linking (or the daily re-read of) a series whose only live product is free switches off any paid product left on one of its sessions (`keepFreeSeriesFree` in `lib/server/zoom/sessions.ts`), so `getTicketFlow` gives `free`, not selling. Places already bought stay valid.
6. **Admin recovery** (`/admin/tickets`, `lib/server/tickets/admin.ts`): one admin-only POST per action under `/api/admin/tickets`, audited in `ticket_audit`. Revoke frees the entry first, then cancels in Zoom; a failed cancel keeps `zoom_ref` and shows under "needs attention". Rename and retry take a counted Zoom attempt. Overlapping attempts that get the same `zoom_ref` are one registration: the later one cancels nothing.

---

## 4. LOS Tree Propagation

### Context
The organisation hierarchy is stored as a materialized path tree in `tree_nodes` using the PostgreSQL `ltree` extension. Each node has a `path` column (e.g., `100001.100045.p_abc123`) that encodes the full ancestor chain. This makes subtree queries O(log n) with a GiST index instead of recursive CTEs.

### Node Types
- **ABO node:** `path` label is the ABO number (e.g., `100001`)
- **No-ABO node:** `path` label is `p_<uuid_no_hyphens>` (e.g., `p_abc123def456`)
- On ABO assignment, the no-ABO label is renamed to the real ABO number and `rebuild_tree_paths` is called to cascade the rename down all descendants.

### LOS Freshness Invariant

The LOS (`los_members` table) is the authoritative source for ABO existence and sponsor relationships. Two invariants hold at all times:

1. **Verification gate:** A standard ABO verification request cannot be submitted (route) or approved (RPC) if `claimed_abo` is not present in `los_members`, or if the LOS `sponsor_abo_number` does not match `claimed_upline_abo`. The admin UI shows a staleness banner when `MAX(last_synced_at)` from `los_members` is older than 7 days.
2. **Import reconciliation:** Every call to `import_los_members` detects sponsor changes by comparing the old `sponsor_abo_number` before the upsert. For each changed row, `profiles.upline_abo_number` is updated and `upsert_tree_node` is called to re-anchor the portal member's tree position.

### Member Verification → Tree Placement

```mermaid
sequenceDiagram
    participant M as Member (Browser)
    participant R as /api/profile/verify-abo (POST)
    participant S as Supabase

    M->>R: POST { claimed_abo, claimed_upline_abo, request_type }
    R->>S: Query los_members WHERE abo_number = claimed_abo
    alt ABO not in LOS
        R-->>M: 422 { error_code: 'abo_not_in_los' }
    else Sponsor mismatch
        R-->>M: 422 { error_code: 'upline_mismatch' }
    else ABO already claimed
        R-->>M: 409 { error_code: 'abo_already_claimed' }
    else Valid
        R->>S: UPSERT abo_verification_requests (status='pending')
        R-->>M: 201
    end
```

```mermaid
sequenceDiagram
    participant A as Admin
    participant R as /api/admin/verify (or /members/verify/[id])
    participant RPC as approve_member_verification (RPC)
    participant S as Supabase

    A->>R: Approve verification
    R->>RPC: approve_member_verification(request_id)
    RPC->>S: SELECT los_members WHERE abo_number = claimed_abo
    alt ABO not in LOS
        RPC-->>R: EXCEPTION 'not found in los_members'
        R-->>A: 500 (surfaces error message)
    else Sponsor mismatch
        RPC-->>R: EXCEPTION 'sponsor mismatch'
        R-->>A: 500
    else ABO already claimed by another profile
        RPC-->>R: EXCEPTION 'already claimed'
        R-->>A: 500
    else Guards pass
        RPC->>S: UPDATE profiles SET role='member', abo_number=claimed_abo, upline_abo_number=claimed_upline_abo
        RPC->>S: UPDATE abo_verification_requests SET status='approved'
        RPC->>S: upsert_tree_node(profile_id, claimed_abo, claimed_upline_abo)
        RPC-->>R: void
        R->>Clerk: updateUserMetadata → role='member'
        R-->>A: 200
    end
```

### upsert_tree_node — Sponsor Resolution with LOS Chain Walk

When a sponsor ABO has no portal profile yet (i.e. no `tree_nodes` row exists for a profile with `abo_number = sponsor_abo`), `upsert_tree_node` walks up the `los_members.sponsor_abo_number` chain to find the nearest ancestor that does have a portal profile + tree node. Max 20 hops, cycle guard via visited-set.

```mermaid
sequenceDiagram
    participant F as upsert_tree_node(profile_id, abo, sponsor_abo)
    participant S as Supabase

    F->>S: Find tree_nodes for profile with abo_number = sponsor_abo
    alt Found
        F->>S: INSERT/UPDATE tree_nodes (parent = found node)
    else Not found — walk LOS chain
        loop up to 20 hops (cycle guard)
            F->>S: SELECT sponsor_abo_number FROM los_members WHERE abo_number = current_walk_abo
            F->>S: Find tree_nodes for profile with abo_number = next_abo
            alt Found
                F->>S: INSERT/UPDATE tree_nodes (parent = found node)
                note over F: Break loop
            else Not found
                note over F: Continue walk
            end
        end
        alt Chain exhausted
            F->>S: INSERT/UPDATE tree_nodes (root placement, parent=NULL)
        end
    end
```

### No-ABO Placement (Manual Verification)

```mermaid
sequenceDiagram
    participant A as Admin
    participant R as /api/admin/verify
    participant S as Supabase

    A->>R: Approve manual verification (upline_abo only, no claimed_abo)
    R->>S: UPDATE profiles SET role='member', upline_abo_number=claimed_upline_abo\n(abo_number stays NULL)
    R->>S: upsert_tree_node(profile_id, NULL, claimed_upline_abo)
    Note over S: p_<uuid> label. LOS chain walk applies for sponsor resolution.
    R->>Clerk: updateUserMetadata → role='member'
    R-->>A: 200
```

### Import Reconciliation (Sponsor Change)

```mermaid
sequenceDiagram
    participant A as Admin
    participant R as /api/admin/los-import
    participant RPC as import_los_members (RPC)
    participant S as Supabase

    A->>R: POST CSV rows
    R->>RPC: import_los_members(rows)
    loop For each row
        RPC->>S: Snapshot old sponsor_abo_number
        RPC->>S: UPSERT los_members
        alt sponsor_abo_number changed
            RPC->>S: UPDATE profiles SET upline_abo_number = new_sponsor WHERE abo_number = row.abo_number
            RPC->>S: upsert_tree_node(profile_id, row.abo_number, new_sponsor)
        end
    end
    RPC-->>R: { inserted, errors }
    R-->>A: 200
```

### Subtree Query Pattern

```mermaid
sequenceDiagram
    participant C as Core member (Browser)
    participant R as /api/profile/los-summary (or /admin/members)
    participant S as Supabase tree_nodes

    C->>R: GET downline
    R->>S: SELECT path FROM tree_nodes WHERE profile_id = caller_profile_id
    S-->>R: caller_path (e.g., '100001.100045')
    R->>S: SELECT * FROM tree_nodes\nWHERE path <@ caller_path\nAND path != caller_path
    S-->>R: All descendant nodes (ltree operator <@)
    R->>S: JOIN profiles on profile_id for each node
    R-->>C: { scope, nodes, caller_abo }

    Note over R,C: Response shape always { scope, nodes, caller_abo }.<br/>Caller must extract .nodes before calling buildTree().
```

### Notification Fan-Out

Tree structure drives targeted notification delivery:
- `get_core_ancestors(uuid)` — returns Core-role profile UUIDs above the given node via ltree ancestor query
- `notify_role_request` — notifies admins + Core ancestors of the requester
- `notify_calendar_event_created` (Core-created) — fans down to all descendants + fans up to Core ancestors
- `run_los_digest` — pg_cron, 06:00 UTC daily, aggregates LOS activity into a single digest notification per member
- Every insert into `member_notifications` passes `trg_member_notifications_respect_preferences`, which drops it if the recipient switched that type off (ADR-021). Members manage this from the settings button on `/notifications`.

### Invariants
- Every `tree_nodes` row has a `path` that is a valid ltree label chain matching the ancestor chain up to root.
- `rebuild_tree_paths` must be called after any ABO number assignment that renames a node label.
- LOS import always wins for tree positioning — `import_los_members` reconciles `upline_abo_number` and re-anchors `tree_nodes` for any member whose sponsor changed.
- No-ABO labels (`p_<uuid>`) are internal identifiers. They are never displayed to users.
- Standard verification: `claimed_abo` must exist in `los_members` and `sponsor_abo_number` must match `claimed_upline_abo`, enforced at both submit (route) and approve (RPC).
- `profiles.upline_abo_number` is always written by `approve_member_verification` (both paths) and by `import_los_members` on sponsor change.

---

## 5. Vital Signs

> Status: **Stable / Implemented** — state model established via 2604-BUG-001 (PR #32) and API corrected via 2604-BUG-002 (PR #33), both 2026-04-14.

### Context

Vital signs track per-member health or qualification markers. Each sign belongs to a `vital_sign_definitions` category (admin-managed). Recording is admin-only — members have read access only. There is no dual-approval and no member confirmation step.

### Data Model

- `vital_sign_definitions` — admin-managed category/label definitions; `is_active` controls whether the definition appears in the member-facing matrix
- `member_vital_signs` — one row per `(profile_id, definition_id)`, UNIQUE constraint enforced at DB level
  - `is_active boolean NOT NULL DEFAULT true` — active/inactive toggle; row is never deleted
  - `recorded_at`, `recorded_by` — updated on every activate (upsert)

### State Machine

```mermaid
stateDiagram-v2
    [*] --> active : Admin activates (POST upsert)
    active --> inactive : Admin deactivates (PATCH is_active=false)
    inactive --> active : Admin re-activates (POST upsert — updates recorded_at/recorded_by)

    note right of active
        Row exists with is_active=true.
        recorded_at and recorded_by reflect
        the most recent activation.
    end note

    note right of inactive
        Row exists with is_active=false.
        History is preserved.
        No data loss on deactivate.
    end note
```

### Activate / Re-activate Flow

```mermaid
sequenceDiagram
    participant A as Admin (Browser)
    participant R as POST /api/admin/members/[id]/vital-signs
    participant S as Supabase member_vital_signs

    A->>R: POST { definition_id }
    R->>R: await auth() → verify admin role → resolve profile_id
    R->>S: UPSERT (profile_id, definition_id)\n  SET is_active=true, recorded_at=now(), recorded_by=admin_profile_id\n  ON CONFLICT (profile_id, definition_id) DO UPDATE
    S-->>R: Upserted row
    R-->>A: 200

    Note over S: Idempotent. Re-activating an existing record<br/>updates recorded_at and recorded_by without<br/>violating the UNIQUE constraint.
```

### Deactivate Flow

```mermaid
sequenceDiagram
    participant A as Admin (Browser)
    participant R as PATCH /api/admin/members/[id]/vital-signs/[definitionId]
    participant S as Supabase member_vital_signs

    A->>R: PATCH (no body required)
    R->>R: await auth() → verify admin role → resolve profile_id
    R->>S: UPDATE member_vital_signs\n  SET is_active=false\n  WHERE profile_id=X AND definition_id=Y
    S-->>R: Updated row
    R-->>A: 200

    Note over S: Row is retained. History preserved.<br/>No DELETE ever issued against member_vital_signs.
```

### Member Profile API (`/api/profile/vital-signs`)

Returns one entry per **active** `vital_sign_definitions` row (`.eq('is_active', true)`), left-joined against `member_vital_signs` for the requesting profile. Each entry carries `is_recorded` and `is_active` so the UI can distinguish unrecorded, recorded-active, and recorded-inactive states without additional queries.

### LOS Tree Surface (`/api/los/tree`)

The tree endpoint fetches **all** vital sign records for each member regardless of `is_active`, and surfaces `is_active` per record. Rendering decisions (active = underlined crimson, inactive = dimmed) are made at the component level (`NodeCard`), not at the query level.

### Invariants
- **Never DELETE from `member_vital_signs`.** Deactivate only (`is_active=false`).
- **Activate = upsert**, not INSERT. This is the only safe path given the UNIQUE constraint.
- Admin-only write access. Members read via `/api/profile/vital-signs` (returns `is_active` per record).
- `/api/profile/vital-signs` filters definitions by `is_active=true` — retired definitions do not appear in the member matrix.
- Definition toggle (enable/disable a definition globally) is a separate concern managed via `vital_sign_definitions` — it does not affect existing `member_vital_signs` rows.
