-- 2611-DEV-826: add 'event_cancelled' to public.notification_type, for the
-- in-app notice a role holder or member attendee gets when an event is
-- cancelled. Its own file: ADD VALUE cannot be used in the transaction that
-- adds it (see 20260816000000_2608_feat_749_role_cancel_enum.sql).
--
-- ROLLBACK: not possible. Postgres has no ALTER TYPE ... DROP VALUE; leave the
-- label present but unused and undo the behaviour in
-- 20261129000400_2611_feat_826_event_cancellations.sql instead.

ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'event_cancelled';
