-- ROLLBACK: no schema change. To undo the copy:
--           UPDATE calendar_events SET in_person_capacity = NULL
--           WHERE in_person_capacity = guest_capacity AND source <> 'zoom';
-- ============================================================
-- [2612-DEV-946] One seat limit: in_person_capacity (roadmap R10, part 1)
--
-- The event drawer's capacity field now writes in_person_capacity, the limit
-- ticket_admit already enforces (coalesce(in_person_capacity, guest_capacity)
-- since 2611-DEV-906). An event whose only limit is the old guest_capacity
-- keeps it here, so the drawer shows and edits the limit that applies.
-- guest_capacity is dropped in part 2.
-- ============================================================

UPDATE public.calendar_events
SET in_person_capacity = guest_capacity
WHERE in_person_capacity IS NULL
  AND guest_capacity IS NOT NULL;
