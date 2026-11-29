-- ROLLBACK: re-run the 'deliver-inapp-notifications' cron.schedule block of
--           20261129000000_2611_chore_768_cron_gate_and_purge.sql, and redeploy
--           supabase/functions/deliver-inapp-notifications from git history.
-- ============================================================
-- [2611-DEV-769] Retire the in-app delivery worker.
--
-- Its only producer, enqueue-document-expiry, writes member_notifications
-- directly since #820, so no in_app queue row is created any more and the
-- worker has nothing to deliver. The function folder is deleted in the same PR;
-- the deployed function is removed by hand (see the PR checklist).
--
-- The in_app enum value and claim_due_notifications stay: the email worker
-- still uses the RPC, and dropping an enum value is a bigger change.
-- ============================================================

SELECT cron.unschedule(jobname)
FROM cron.job
WHERE jobname = 'deliver-inapp-notifications';
