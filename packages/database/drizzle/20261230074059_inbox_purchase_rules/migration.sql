-- Moves the Inbox order Purchase from the built-in order ad signal to Auto send
-- rules: every workspace that had Meta on and an Inbox order gets an "order
-- accepted -> Purchase" rule on each connected destination. A destination with an
-- enabled rule that already sends this is skipped, so a second run adds nothing.
-- Ids are snowflakes of this transaction's millisecond in place id 0, which no
-- app process draws: they cannot collide with app ids, and they identify these
-- rules for the rollback in docs/conversions.md.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
SET LOCAL statement_timeout = '120s';--> statement-breakpoint
WITH targets AS (
  SELECT w."id" AS "workspaceId"
  FROM "Workspace" w
  LEFT JOIN "EcommerceSettings" s ON s."workspaceId" = w."id"
  WHERE w."purgeStartedAt" IS NULL
    AND coalesce(s."adSignals"->>'meta', 'true') <> 'false'
    AND EXISTS (SELECT 1 FROM "Order" o WHERE o."workspaceId" = w."id" AND o."source" = 'manual')
),
-- The connected destinations, as resolveCapiConnection reads them. WhatsApp
-- accepts ad customers only.
destinations AS (
  SELECT "workspaceId", 'messenger'::"adsConversionChannel" AS "channel", "id" AS "messengerId", NULL::bigint AS "instagramId", NULL::bigint AS "whatsappId", 'everyone'::"adsConversionRuleAudience" AS "audience"
  FROM "IntegrationMessenger"
  WHERE "capiDisconnectedAt" IS NULL AND coalesce("datasetId", '') <> '' AND ("capiAccessToken" IS NOT NULL OR "hasCapiScope")
  UNION ALL
  SELECT "workspaceId", 'instagram'::"adsConversionChannel", NULL::bigint, "id", NULL::bigint, 'everyone'::"adsConversionRuleAudience"
  FROM "IntegrationInstagram"
  WHERE "type" = 'facebook' AND "capiDisconnectedAt" IS NULL AND coalesce("datasetId", '') <> '' AND ("capiAccessToken" IS NOT NULL OR "hasCapiScope")
  UNION ALL
  SELECT "workspaceId", 'whatsapp'::"adsConversionChannel", NULL::bigint, NULL::bigint, "id", 'adAttributed'::"adsConversionRuleAudience"
  FROM "IntegrationWhatsapp"
  WHERE "capiDisconnectedAt" IS NULL AND coalesce("datasetId", '') <> ''
),
missing AS (
  SELECT d.*, row_number() OVER (ORDER BY d."workspaceId", d."channel", d."messengerId", d."instagramId", d."whatsappId") - 1 AS "position"
  FROM destinations d
  JOIN targets t ON t."workspaceId" = d."workspaceId"
  WHERE NOT EXISTS (
    SELECT 1 FROM "AdsConversionRule" r
    WHERE r."workspaceId" = d."workspaceId"
      AND r."channel" = d."channel"
      AND r."integrationMessengerId" IS NOT DISTINCT FROM d."messengerId"
      AND r."integrationInstagramId" IS NOT DISTINCT FROM d."instagramId"
      AND r."integrationWhatsappId" IS NOT DISTINCT FROM d."whatsappId"
      AND r."enabled"
      AND r."eventType" = 'purchase'
      AND r."valueSource" = 'orderTotal'
      AND r."frequency" = 'oncePerDay'
      AND r."audience" = d."audience"
      AND r."trigger"->>'type' = 'orderStatus'
      AND r."trigger"->'statuses' @> '["orderAccepted"]'::jsonb
      AND r."trigger"->'statuses' <@ '["orderAccepted"]'::jsonb
      AND (coalesce(jsonb_array_length(r."trigger"->'sources'), 0) = 0 OR r."trigger"->'sources' @> '["manual"]'::jsonb)
  )
),
-- Milliseconds since the snowflake epoch, 2004-02-01 UTC.
clock AS (
  SELECT floor(extract(epoch FROM now()) * 1000)::bigint - 1075593600000 AS "ms"
)
INSERT INTO "AdsConversionRule" ("id", "workspaceId", "channel", "integrationMessengerId", "integrationInstagramId", "integrationWhatsappId", "eventType", "trigger", "valueSource", "frequency", "audience", "enabled", "createdAt", "updatedAt")
SELECT
  (c."ms" + m."position" / 1024) * 16384 + m."position" % 1024,
  m."workspaceId", m."channel", m."messengerId", m."instagramId", m."whatsappId",
  'purchase',
  '{"type":"orderStatus","statuses":["orderAccepted"],"sources":["manual"]}'::jsonb,
  'orderTotal', 'oncePerDay', m."audience", true, now(), now()
FROM missing m
CROSS JOIN clock c;
