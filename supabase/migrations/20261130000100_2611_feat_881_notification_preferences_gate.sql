-- =============================================================================
-- Migration: 20261130000100_2611_feat_881_notification_preferences_gate.sql
-- Issue:     2611-DEV-881
--
-- notification_preferences existed since 20260705000300 but only the
-- enqueue-document-expiry edge function read it: the 11 SQL trigger functions
-- and the ~10 TypeScript paths that create member notifications all ignored it.
--
-- Instead of editing every producer, one BEFORE INSERT trigger on
-- member_notifications drops the row (RETURN NULL) when its recipient has
-- turned in-app notifications off, globally (in_app_enabled = false) or for
-- that type (preferences -> 'in_app' ->> <type> = 'false'). Every producer
-- inserts without reading the row back, so a dropped row is invisible to them.
--
-- preferences shape (written by /api/notifications/preferences, which owns the
-- category -> type mapping in lib/notifications/registry.ts):
--   { "in_app": { "<notification_type>": false, ... },
--     "email":  { "<email template key>": false, ... } }
-- An absent key means on. Only the literal JSON false turns a type off, so a
-- malformed value fails open (the notification is still delivered).
--
-- Additive and backward-compatible: no producer changes, no column changes.
-- With no preferences rows (today's state) every insert passes unchanged.
--
-- SECURITY DEFINER so the read of notification_preferences sees the row
-- whatever role the insert runs as. A trigger function cannot be called as an
-- RPC, so it needs no in-body authorization check.
--
-- ROLLBACK:
--   DROP TRIGGER IF EXISTS trg_member_notifications_respect_preferences ON public.member_notifications;
--   DROP FUNCTION IF EXISTS public.member_notifications_respect_preferences();
-- =============================================================================

CREATE OR REPLACE FUNCTION public.member_notifications_respect_preferences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_in_app_enabled boolean;
  v_preferences    jsonb;
BEGIN
  SELECT np.in_app_enabled, np.preferences
    INTO v_in_app_enabled, v_preferences
    FROM public.notification_preferences np
   WHERE np.profile_id = NEW.profile_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_in_app_enabled IS FALSE THEN
    RETURN NULL;
  END IF;

  IF (v_preferences -> 'in_app' -> (NEW.type::text)) = 'false'::jsonb THEN
    RETURN NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_member_notifications_respect_preferences ON public.member_notifications;

CREATE TRIGGER trg_member_notifications_respect_preferences
  BEFORE INSERT ON public.member_notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.member_notifications_respect_preferences();

-- The feed is read newest-first per member, skipping soft-deleted rows, and now
-- paged by created_at (2611-DEV-881). The existing indexes cover profile_id
-- alone and unread rows only.
CREATE INDEX IF NOT EXISTS member_notifications_feed_idx
  ON public.member_notifications USING btree (profile_id, created_at DESC)
  WHERE deleted_at IS NULL;
