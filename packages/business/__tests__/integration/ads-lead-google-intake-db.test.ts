// @vitest-environment node

/**
 * Google lead form intake on the production service functions, against real PostgreSQL: the
 * address and its key (create, rotate with grace, delete), the receipt stored before the answer,
 * the dedupe on Google's lead id, test leads, ad keys, the processing floor and the purge.
 * Needs a database of its own; skipped without DATABASE_URL.
 */

import {
  integrationGoogleAdsModel,
  integrationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

const enqueueAdsLeadIntake = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueAdsLeadIntake,
}))

const serverUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()
const throwaway = serverUrl
  ? await createThrowawayDatabase(serverUrl, "google_intake")
  : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const payloadOf = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  lead_id: "lead-1",
  google_key: "irrelevant-here",
  form_id: "555",
  campaign_id: "777",
  user_column_data: [
    { column_id: "FULL_NAME", column_name: "Full name", string_value: "An" },
    { column_id: "EMAIL", string_value: "an@example.test" },
  ],
  ...overrides,
})

describe.skipIf(!throwaway)(
  "google lead intake (production paths)",
  async () => {
    const { db, sql } = await import("@chatbotx.io/database/client")
    const { adsLeadWebhookEndpointService } = await import(
      "../../src/ads-lead/webhook-endpoint"
    )
    const { storeGoogleLead } = await import("../../src/ads-lead/google-intake")
    const { parseGoogleLeadBody } = await import(
      "../../src/ads-lead/google-lead-payload"
    )
    const { endpointKeyMatches } = await import(
      "../../src/ads-lead/webhook-endpoint-key"
    )
    const { adsLeadWebhookEndpointRepository } = await import(
      "@chatbotx.io/database/repositories/ads-lead/webhook-endpoint"
    )

    let workspaceId: string
    const rows = async (text: ReturnType<typeof sql>) =>
      (await db.execute<Record<string, unknown>>(text)).rows

    const connectGoogle = async (customerId = "1234567890") => {
      const [integration] = await db
        .insert(integrationModel)
        .values({ workspaceId, integrationType: "google-ads" })
        .returning({ id: integrationModel.id })
      await db.insert(integrationGoogleAdsModel).values({
        workspaceId,
        integrationId: integration?.id as string,
        auth: {},
        customerId,
        descriptiveName: "Shop account",
      })
    }
    const makeEndpoint = async () => {
      await connectGoogle()
      const created = await adsLeadWebhookEndpointService.createForGoogle({
        workspaceId,
      })
      const endpoint = await adsLeadWebhookEndpointRepository.findByPublicId(
        created.publicId,
      )
      return { created, endpoint: endpoint as NonNullable<typeof endpoint> }
    }
    const deliver = async (
      endpoint: { id: string; workspaceId: string; adAccountId: string },
      body: Record<string, unknown>,
    ) => {
      const payload = parseGoogleLeadBody(JSON.stringify(body))
      if (!payload) {
        throw new Error("test payload is not a lead")
      }
      await storeGoogleLead({ endpoint, payload })
    }

    beforeEach(async () => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await db
        .insert(userModel)
        .values({ email: `google-intake-${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({
          name: `google-intake-${suffix}`,
          ownerId: user?.id as string,
        })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace?.id as string
      enqueueAdsLeadIntake.mockReset()
      await db.execute(sql`
      UPDATE "AdsLeadRollout" SET "mode" = 'receipts', "hold" = false, "quietUntil" = NULL,
        "backfillDoneAt" = now(),
        "capabilities" = '{"receiptAcceptance":1,"processing":2,"maintenance":1}'::jsonb
      WHERE "id" = 1
    `)
    })

    afterAll(async () => {
      await throwaway?.drop()
    })

    test("the address is made for the connected account, keeps no key in the clear, and refuses a second one", async () => {
      await expect(
        adsLeadWebhookEndpointService.createForGoogle({ workspaceId }),
      ).rejects.toMatchObject({ code: "adsLeadGoogleNotConnected" })

      const { created, endpoint } = await makeEndpoint()
      expect(endpoint.adAccountId).toBe("1234567890")
      expect(created.adAccountName).toBe("Shop account")
      expect(created.key).not.toBe(endpoint.keyHash)
      const stored = JSON.stringify(
        await rows(sql`SELECT * FROM "AdsLeadWebhookEndpoint"`),
      )
      expect(stored).not.toContain(created.key)
      await expect(endpointKeyMatches(endpoint, created.key)).resolves.toBe(
        true,
      )
      await expect(endpointKeyMatches(endpoint, "wrong")).resolves.toBe(false)
      await expect(
        adsLeadWebhookEndpointService.createForGoogle({ workspaceId }),
      ).rejects.toMatchObject({ code: "adsLeadEndpointExists" })
      const listed = await adsLeadWebhookEndpointService.list(workspaceId)
      expect(listed.map((item) => item.publicId)).toEqual([created.publicId])
      expect(JSON.stringify(listed)).not.toContain(created.key)
    })

    test("a rotated key replaces the old one, which keeps working for its grace, even after a second rotation", async () => {
      const { created } = await makeEndpoint()
      const second = await adsLeadWebhookEndpointService.rotateKey({
        workspaceId,
        id: created.id,
      })
      const third = await adsLeadWebhookEndpointService.rotateKey({
        workspaceId,
        id: created.id,
      })
      const endpoint = (await adsLeadWebhookEndpointRepository.findByPublicId(
        created.publicId,
      )) as NonNullable<
        Awaited<
          ReturnType<typeof adsLeadWebhookEndpointRepository.findByPublicId>
        >
      >
      for (const key of [created.key, second.key, third.key]) {
        await expect(endpointKeyMatches(endpoint, key)).resolves.toBe(true)
      }
      const afterGrace = new Date(Date.now() + 25 * 60 * 60 * 1000)
      await expect(
        endpointKeyMatches(endpoint, created.key, afterGrace),
      ).resolves.toBe(false)
      await expect(
        endpointKeyMatches(endpoint, third.key, afterGrace),
      ).resolves.toBe(true)
      await expect(
        adsLeadWebhookEndpointService.rotateKey({ workspaceId, id: "999999" }),
      ).rejects.toMatchObject({ code: "adsLeadEndpointNotFound" })
    })

    test("a delivery is stored as a receipt before the call returns, and a repeat of the lead id stores nothing more", async () => {
      const { endpoint } = await makeEndpoint()
      await deliver(
        endpoint,
        payloadOf({ is_test: false, lead_submit_time: "2026-12-28T01:02:03Z" }),
      )
      const [lead] = await rows(sql`
      SELECT "state", "network", "leadgenId", "formId", "campaignId", "adId", "isTest", "contactId",
        "answers", "submittedAt", "route" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint
    `)
      expect(lead).toMatchObject({
        state: "received",
        network: "google",
        leadgenId: "lead-1",
        formId: "555",
        campaignId: "777",
        adId: null,
        isTest: false,
        contactId: null,
      })
      expect(lead?.answers).toEqual([
        { name: "Full name", values: ["An"], columnId: "FULL_NAME" },
        { name: "EMAIL", values: ["an@example.test"], columnId: "EMAIL" },
      ])
      expect(new Date(lead?.submittedAt as string).toISOString()).toBe(
        "2026-12-28T01:02:03.000Z",
      )
      expect(JSON.stringify(lead?.route)).not.toContain("an@example.test")
      expect(enqueueAdsLeadIntake).toHaveBeenCalledTimes(1)

      await deliver(endpoint, payloadOf({ google_key: "a-retry" }))
      const count = await rows(
        sql`SELECT count(*)::int AS "count" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      expect(count[0]?.count).toBe(1)
    })

    test("a test lead is flagged, and a video lead gets the adGroup~ad key", async () => {
      const { endpoint } = await makeEndpoint()
      await deliver(
        endpoint,
        payloadOf({
          lead_id: "lead-video",
          is_test: true,
          adgroup_id: "31",
          creative_id: "41",
        }),
      )
      const [lead] = await rows(sql`
      SELECT "isTest", "adId", "adsetId" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = 'lead-video'
    `)
      expect(lead).toEqual({ isTest: true, adId: "31~41", adsetId: "31" })
      const stamped = await rows(
        sql`SELECT "lastTestReceivedAt" FROM "AdsLeadWebhookEndpoint" WHERE "id" = ${endpoint.id}::bigint`,
      )
      expect(stamped[0]?.lastTestReceivedAt).not.toBeNull()
    })

    test("the click id is kept from the raw delivery, and an unusable one is dropped without losing the lead", async () => {
      const { endpoint } = await makeEndpoint()
      await deliver(
        endpoint,
        payloadOf({ lead_id: "click-1", gcl_id: "Cj0KCQiA-click-id-0001" }),
      )
      await deliver(endpoint, payloadOf({ lead_id: "click-2", gcl_id: "x" }))
      await deliver(endpoint, payloadOf({ lead_id: "click-3" }))
      const stored = await rows(sql`
        SELECT "leadgenId", "clickId" FROM "FacebookLeadAdsLead"
        WHERE "workspaceId" = ${workspaceId}::bigint ORDER BY "leadgenId"
      `)
      expect(stored).toEqual([
        { leadgenId: "click-1", clickId: "Cj0KCQiA-click-id-0001" },
        { leadgenId: "click-2", clickId: null },
        { leadgenId: "click-3", clickId: null },
      ])
    })

    test("changing the status of a test lead stores no event, and of a real lead stores one", async () => {
      const { adsLeadService } = await import("../../src/ads-lead/leads")
      const { endpoint } = await makeEndpoint()
      await deliver(endpoint, payloadOf({ lead_id: "t1", is_test: true }))
      await deliver(endpoint, payloadOf({ lead_id: "r1" }))
      await db.execute(sql`
      UPDATE "FacebookLeadAdsLead" SET "state" = 'ready' WHERE "workspaceId" = ${workspaceId}::bigint
    `)
      const actor = { scope: "token:test", userId: null, via: "api" as const }
      for (const leadgenId of ["t1", "r1"]) {
        const [lead] = await rows(
          sql`SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId} AND "workspaceId" = ${workspaceId}::bigint`,
        )
        await adsLeadService.setStatus({
          workspaceId,
          leadId: lead?.id as string,
          status: "qualified",
          actor,
        })
      }
      const events = await rows(sql`
      SELECT lead."leadgenId", event."kind" FROM "AdsLeadEvent" AS event
      JOIN "FacebookLeadAdsLead" AS lead ON lead."id" = event."leadId"
      WHERE event."workspaceId" = ${workspaceId}::bigint
    `)
      expect(events).toEqual([{ leadgenId: "r1", kind: "statusChanged" }])
    })

    test("when the receipt engine is off nothing is stored and the delivery fails so Google delivers again", async () => {
      const { endpoint } = await makeEndpoint()
      await db.execute(
        sql`UPDATE "AdsLeadRollout" SET "mode" = 'legacy' WHERE "id" = 1`,
      )
      await expect(deliver(endpoint, payloadOf())).rejects.toThrow()
      const count = await rows(
        sql`SELECT count(*)::int AS "count" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      expect(count[0]?.count).toBe(0)
    })

    test("a delivery after the address was deleted is refused and stores nothing", async () => {
      const { created, endpoint } = await makeEndpoint()
      await adsLeadWebhookEndpointService.delete({
        workspaceId,
        id: created.id,
      })
      await expect(deliver(endpoint, payloadOf())).rejects.toMatchObject({
        code: "adsLeadEndpointNotFound",
      })
      const count = await rows(
        sql`SELECT count(*)::int AS "count" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      expect(count[0]?.count).toBe(0)
    })

    test("an erased lead id is never stored again", async () => {
      const { endpoint } = await makeEndpoint()
      await db.execute(sql`
      INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
      VALUES (${workspaceId}::bigint, 'google', 'lead-1')
    `)
      await deliver(endpoint, payloadOf())
      const count = await rows(
        sql`SELECT count(*)::int AS "count" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      expect(count[0]?.count).toBe(0)
    })

    test("the first Google endpoint raises the processing floor so an older worker stops claiming", async () => {
      await makeEndpoint()
      const [row] = await rows(
        sql`SELECT "capabilities" FROM "AdsLeadRollout" WHERE "id" = 1`,
      )
      expect(row?.capabilities).toMatchObject({ processing: 4, maintenance: 4 })
    })

    test("deleting the workspace removes its addresses", async () => {
      await makeEndpoint()
      await db.execute(
        sql`DELETE FROM "Workspace" WHERE "id" = ${workspaceId}::bigint`,
      )
      const count = await rows(
        sql`SELECT count(*)::int AS "count" FROM "AdsLeadWebhookEndpoint" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      expect(count[0]?.count).toBe(0)
    })
  },
)
