-- Cleanup of the OLD `feat/platform-ai-providers` schema on a LOCAL database.
--
-- Run by hand, once, before `db:migrate` of the `refactor/ai-platform` branch,
-- and ONLY on a local/dev database that ran the old branch's three migrations:
--   20261201073329_platform_ai_credential
--   20261201161207_add_platform_ai_model_policy
--   20261202142130_add_platform_ai_usage_daily
-- The old branch never ran on staging or any shared database.
--
--   docker exec -i chatbotx-postgres-1 psql -U chatbotx -d chatbotx \
--     -v ON_ERROR_STOP=1 < scripts/platform-ai/cleanup-old-migrations.sql
--
-- What it does, in ONE transaction (all or nothing):
--   0. Preflight: when neither old marker exists (table `PlatformAiModelPolicy`
--      or column `DecisionConnection.credentialSource`) it raises a NOTICE and
--      changes nothing. Running it a second time is therefore a no-op, and it
--      never touches the NEW `PlatformAiCredential` / `PlatformAiUsageDaily`
--      tables (each old table is dropped only when it still has its old shape).
--   1. DATA LOSS (dev data only): deletes every `DecisionConnection` row with
--      `credentialSource = 'platform'` or `credential IS NULL` — connections
--      that used the old branch's platform key are not valid any more and would
--      block `credential SET NOT NULL`. `DecisionProfile` rows pointing at them
--      (FK is ON DELETE RESTRICT) are deleted first. Every deleted id is listed
--      in a NOTICE.
--   2. Restores `DecisionConnection`: drops CHECK
--      `DecisionConnection_credential_source_check`, column `credentialSource`,
--      sets `credential` NOT NULL, drops type `DecisionCredentialSource`.
--   3. Drops the old `PlatformAiUsageDaily`, `PlatformAiModelPolicy`,
--      `PlatformAiCredential` and the types `PlatformAiCredentialKind`,
--      `PlatformAiCredentialProvider`.
--   4. Deletes exactly the three old rows from `drizzle.__drizzle_migrations`,
--      matched by name AND hash (never by time range). A row with a known name
--      but another hash is left alone and reported.

BEGIN;

DO $cleanup$
DECLARE
  has_policy boolean := to_regclass('public."PlatformAiModelPolicy"') IS NOT NULL;
  has_source boolean := EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'DecisionConnection'
      AND column_name = 'credentialSource'
  );
  old_credential boolean := EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'PlatformAiCredential'
      AND column_name = 'kind'
  );
  old_usage boolean := EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'PlatformAiUsageDaily'
      AND column_name = 'chargeMode'
  );
  bad_connection_ids bigint[];
  profile_ids bigint[];
  deleted_count integer;
  r record;
BEGIN
  IF NOT has_policy AND NOT has_source THEN
    RAISE NOTICE 'No old platform-ai schema found (no PlatformAiModelPolicy table, no DecisionConnection.credentialSource column). Nothing to do.';
    RETURN;
  END IF;

  -- 1 + 2. DecisionConnection back to the `main` shape.
  IF has_source THEN
    EXECUTE $q$
      SELECT coalesce(array_agg(id ORDER BY id), '{}')
      FROM "DecisionConnection"
      WHERE "credentialSource"::text = 'platform' OR "credential" IS NULL
    $q$ INTO bad_connection_ids;

    IF cardinality(bad_connection_ids) > 0 THEN
      SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO profile_ids
      FROM "DecisionProfile"
      WHERE "connectionId" = ANY (bad_connection_ids);

      RAISE NOTICE 'Deleting DecisionConnection rows that used the old platform key or have no credential: %', bad_connection_ids;
      IF cardinality(profile_ids) > 0 THEN
        RAISE NOTICE 'Deleting DecisionProfile rows that point at them: %', profile_ids;
        DELETE FROM "DecisionProfile" WHERE id = ANY (profile_ids);
      END IF;
      DELETE FROM "DecisionConnection" WHERE id = ANY (bad_connection_ids);
    ELSE
      RAISE NOTICE 'No DecisionConnection row uses the old platform key or has a NULL credential.';
    END IF;

    ALTER TABLE "DecisionConnection"
      DROP CONSTRAINT IF EXISTS "DecisionConnection_credential_source_check";
    ALTER TABLE "DecisionConnection" DROP COLUMN "credentialSource";
    ALTER TABLE "DecisionConnection" ALTER COLUMN "credential" SET NOT NULL;
    RAISE NOTICE 'DecisionConnection restored: credentialSource dropped, credential NOT NULL.';
  END IF;
  DROP TYPE IF EXISTS "DecisionCredentialSource";

  -- 3. Old platform-ai tables and types (only in their old shape).
  IF old_usage THEN
    DROP TABLE "PlatformAiUsageDaily";
    RAISE NOTICE 'Dropped old PlatformAiUsageDaily.';
  END IF;
  DROP TABLE IF EXISTS "PlatformAiModelPolicy";
  IF old_credential THEN
    DROP TABLE "PlatformAiCredential";
    RAISE NOTICE 'Dropped old PlatformAiCredential.';
  END IF;
  DROP TYPE IF EXISTS "PlatformAiCredentialKind";
  DROP TYPE IF EXISTS "PlatformAiCredentialProvider";

  -- 4. Exactly the three old migration rows, by name AND hash.
  DELETE FROM drizzle.__drizzle_migrations m
  USING (VALUES
    ('20261201073329_platform_ai_credential', 'b84131666c0036e185800f424dd23b1d626a4754b05f68db42c78777ed26c2c7'),
    ('20261201161207_add_platform_ai_model_policy', 'af76f033502a18f0e285b21c58300f0b71e5bd6f7df6c02ba387e2af978b2c99'),
    ('20261202142130_add_platform_ai_usage_daily', '399371096501a9a8f4d13c00b9488316702408885378eec355259815c7be00c3')
  ) AS old(name, hash)
  WHERE m.name = old.name AND m.hash = old.hash;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RAISE NOTICE 'Deleted % old migration history row(s).', deleted_count;

  FOR r IN
    SELECT id, name, hash FROM drizzle.__drizzle_migrations
    WHERE name IN (
      '20261201073329_platform_ai_credential',
      '20261201161207_add_platform_ai_model_policy',
      '20261202142130_add_platform_ai_usage_daily'
    )
  LOOP
    RAISE NOTICE 'Left alone (hash differs, check by hand): id=% name=% hash=%', r.id, r.name, r.hash;
  END LOOP;
END
$cleanup$;

COMMIT;
