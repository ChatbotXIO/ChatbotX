-- Release 1a, step 3 of 4. Two triggers on "FacebookLeadAdsLead".
--
-- 1. Row trigger "FacebookLeadAdsLead_1_guard" (BEFORE INSERT, and UPDATE of the scope columns):
--    a. tenancy: with an automation, the lead's "workspaceId" is the automation's (set when NULL, error when
--       different); a missing automation is left to the foreign key to report;
--    b. on insert, a row written by code that predates this release ("engineProtocol" NULL) is refused once
--       the rollout is in 'receipts' mode. The read of the rollout row is FOR SHARE, so it conflicts with
--       the controller's flip (FOR UPDATE): no such insert can commit after the flip;
--    c. on insert, under the identity advisory lock (public.ads_lead_identity_lock_key, the same key the
--       erasure and the lead processors take, always after the rollout row), a tombstone in "AdsLeadErasure"
--       for the identity refuses the row, so an erased lead is never stored again.
--    It does not police later updates by a paused old worker.
-- 2. Statement trigger "FacebookLeadAdsLead_2_capture_identities" (AFTER DELETE, transition table): copies
--    (workspace, network, lead id, contact) of every deleted row that has both a workspace and a contact into
--    "AdsLeadIdentity", so an automation delete (which cascades its leads away) cannot lose the link between
--    a person and a lead the contact-deletion hook must later erase. Idempotent (ON CONFLICT DO NOTHING).
-- Re-runnable: CREATE OR REPLACE FUNCTION, and each trigger is dropped before it is created.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
SET LOCAL statement_timeout = '60s';--> statement-breakpoint
SET LOCAL idle_in_transaction_session_timeout = '60s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ads_lead_identity_lock_key(network text, leadgen_id text) RETURNS bigint
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT hashtextextended('ads-lead' || chr(31) || network || chr(31) || leadgen_id, 0)
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ads_lead_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  automation_workspace bigint;
  rollout_mode text;
BEGIN
  IF NEW."automationId" IS NOT NULL THEN
    SELECT "workspaceId" INTO automation_workspace
    FROM "FacebookLeadAdsAutomation" WHERE "id" = NEW."automationId";
    IF FOUND THEN
      IF NEW."workspaceId" IS NULL THEN
        NEW."workspaceId" := automation_workspace;
      ELSIF NEW."workspaceId" <> automation_workspace THEN
        RAISE EXCEPTION 'ads lead workspace does not match its automation' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Lock order everywhere: the rollout row first, then the identity lock.
    IF NEW."engineProtocol" IS NULL THEN
      SELECT "mode" INTO rollout_mode FROM "AdsLeadRollout" WHERE "id" = 1 FOR SHARE;
      IF rollout_mode = 'receipts' THEN
        RAISE EXCEPTION 'ads leads are accepted as receipts, not by this writer' USING ERRCODE = 'check_violation';
      END IF;
    END IF;

    IF NEW."workspaceId" IS NOT NULL THEN
      -- The same lock the erasure takes before it writes a tombstone: an insert that raced an
      -- erasure either commits first (the erasure then scrubs it) or sees the tombstone.
      PERFORM pg_advisory_xact_lock(public.ads_lead_identity_lock_key(NEW."network", NEW."leadgenId"));
      IF EXISTS (
        SELECT 1 FROM "AdsLeadErasure"
        WHERE "workspaceId" = NEW."workspaceId" AND "network" = NEW."network" AND "leadgenId" = NEW."leadgenId"
      ) THEN
        RAISE EXCEPTION 'ads lead identity was erased' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ads_lead_capture_identities() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
  SELECT DISTINCT deleted."workspaceId", deleted."network", deleted."leadgenId", deleted."contactId"
  FROM deleted_leads AS deleted
  WHERE deleted."workspaceId" IS NOT NULL AND deleted."contactId" IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "FacebookLeadAdsLead_1_guard" ON "FacebookLeadAdsLead";--> statement-breakpoint
CREATE TRIGGER "FacebookLeadAdsLead_1_guard" BEFORE INSERT OR UPDATE OF "workspaceId", "automationId" ON "FacebookLeadAdsLead"
  FOR EACH ROW EXECUTE FUNCTION public.ads_lead_guard();--> statement-breakpoint
DROP TRIGGER IF EXISTS "FacebookLeadAdsLead_2_capture_identities" ON "FacebookLeadAdsLead";--> statement-breakpoint
CREATE TRIGGER "FacebookLeadAdsLead_2_capture_identities" AFTER DELETE ON "FacebookLeadAdsLead"
  REFERENCING OLD TABLE AS deleted_leads
  FOR EACH STATEMENT EXECUTE FUNCTION public.ads_lead_capture_identities();
