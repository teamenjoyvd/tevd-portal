-- ROLLBACK: DROP TABLE IF EXISTS public.email_languages;
-- ============================================================
-- [2612-DEV-1062] The language each person reads, by email address (ADR-025)
--
-- Every email goes to an address: a guest's, a buyer's or a member's. One row
-- per address answers for all three without touching the ticketing functions.
-- No row means Bulgarian. Written and read by the service role only; erased by
-- anonymisePerson (lib/server/tickets/admin.ts).
-- ============================================================

CREATE TABLE public.email_languages (
  email      text        PRIMARY KEY CHECK (email = lower(btrim(email)) AND email <> ''),
  lang       text        NOT NULL CHECK (lang IN ('bg', 'en')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- No policy: RLS on with none denies everyone but the service role.
ALTER TABLE public.email_languages ENABLE ROW LEVEL SECURITY;
