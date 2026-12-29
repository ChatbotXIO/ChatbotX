// @vitest-environment node

/**
 * The receipt engine's database rules on the production service methods, against real
 * PostgreSQL: node heartbeats, the rollout controller (every refusal, the flip, the quiet
 * period, the exact admission cutoff, hold and drain), leased receipt processing (claim,
 * fencing, erasure, arbitration against the first processor, failure classes, idempotent
 * completion), quarantine recovery and discard, and the two identity repairs.
 * Needs a database of its own (the rollout row is flipped); skipped without `DATABASE_URL`.
 */

import {
  contactModel,
  facebookLeadAdsAutomationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob: vi.fn(),
  integrationQueue: { getJob: vi.fn().mockResolvedValue(null) },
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
  ? await createThrowawayDatabase(serverUrl, "business_engine")
  : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const route = {
  receiptScope: {
    workspaceId: "1",
    integrationId: "1",
    ownerUserId: null,
    appId: "app",
    routeFamily: "platform",
    stampedAt: "2026-12-27T00:00:00.000Z",
  },
  integrationType: "messenger",
  integrationIdentifier: "page",
  pageId: "page",
  formId: "f",
}

describe.skipIf(!throwaway)("ads lead engine (production paths)", async () => {
  const { db, sql } = await import("@chatbotx.io/database/client")
  const { ADS_LEAD_PROTOCOL } = await import("../../src/ads-lead/protocol")
  const { facebookLeadAdsLeadService } = await import(
    "../../src/facebook-lead-ads-automation/service"
  )
  const { adsLeadReceiptService } = await import(
    "../../src/ads-lead/receipt-processing"
  )
  const { holdAdsLeadRollout, runAdsLeadRolloutController } = await import(
    "../../src/ads-lead/rollout"
  )
  const { runAdsLeadErasureReconcile, runAdsLeadIdentityBackfill } =
    await import("../../src/ads-lead/maintenance")
  const { adsLeadRolloutRepository, AdsLeadLeaseLostError } = await import(
    "@chatbotx.io/database/repositories/ads-lead"
  )

  let workspaceId: string
  let otherWorkspaceId: string
  let automationId: string
  let leadSequence = 0
  const nextLeadgenId = () => `engine-${Date.now()}-${++leadSequence}`

  const rows = async (text: ReturnType<typeof sql>) =>
    (await db.execute<Record<string, unknown>>(text)).rows

  const lead = async (id: string) =>
    (
      await rows(
        sql`SELECT * FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
      )
    )[0] as Record<string, unknown>

  const setRollout = (set: ReturnType<typeof sql>) =>
    db.execute(sql`UPDATE "AdsLeadRollout" SET ${set} WHERE "id" = 1`)

  const insertContact = async (): Promise<string> => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    return contact?.id ?? ""
  }

  /** A stored receipt (state `received`), due now unless a quiet period holds it. */
  const receipt = async (
    state: "received" | "quarantined" = "received",
    ownWorkspaceId = workspaceId,
  ): Promise<{ id: string; leadgenId: string }> => {
    const leadgenId = nextLeadgenId()
    await facebookLeadAdsLeadService.acceptReceipt({
      workspaceId: ownWorkspaceId,
      leadgenId,
      formId: "f",
      route,
      state,
      onlyInReceiptsMode: false,
    })
    const [row] = await rows(
      sql`SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}`,
    )
    return { id: row?.id as string, leadgenId }
  }

  const claimLease = async (id: string) => {
    const claim = await adsLeadReceiptService.claim(id)
    if (claim.kind !== "claimed") {
      throw new Error(`expected a claim, got ${claim.kind}`)
    }
    return claim.lease
  }

  const makeDue = (id: string) =>
    db.execute(sql`
      UPDATE "FacebookLeadAdsLead" SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = ${id}::bigint
    `)

  const expireLease = (id: string) =>
    db.execute(sql`
      UPDATE "FacebookLeadAdsLead" SET "processingLeaseUntil" = now() - interval '1 second' WHERE "id" = ${id}::bigint
    `)

  const resetRollout = async () => {
    await setRollout(sql`
      "mode" = 'legacy', "hold" = false, "holdReason" = NULL, "quietUntil" = NULL, "everEnabledAt" = NULL,
      "firstProtocol1At" = NULL, "identityBackfillDoneAt" = NULL,
      "capabilities" = '{"receiptAcceptance":1,"processing":1,"maintenance":1}'::jsonb
    `)
    await db.execute(sql`DELETE FROM "AdsLeadRolloutNode"`)
  }

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `ads-lead-engine-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `lead-engine-${suffix}`, ownerId: user?.id as string })
      .returning({ id: workspaceModel.id })
    const [other] = await db
      .insert(workspaceModel)
      .values({
        name: `lead-engine-other-${suffix}`,
        ownerId: user?.id as string,
      })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace?.id as string
    otherWorkspaceId = other?.id as string
    const [automation] = await db
      .insert(facebookLeadAdsAutomationModel)
      .values({
        name: `Leads ${suffix}`,
        workspaceId,
        pageId: "page",
        formId: `form-${suffix}`,
        fieldMapping: [],
      })
      .returning({ id: facebookLeadAdsAutomationModel.id })
    automationId = automation?.id as string
    await db.execute(sql`DELETE FROM "FacebookLeadAdsLead"`)
    await resetRollout()
  })

  afterAll(async () => {
    await db.$client.end()
    await throwaway?.drop()
  })

  describe("node heartbeats", () => {
    test("record a node, stamp firstProtocol1At once and prune nodes silent for an hour", async () => {
      await db.execute(sql`
        INSERT INTO "AdsLeadRolloutNode" ("nodeId", "kind", "protocol", "processId", "lastSeen")
        VALUES ('old', 'worker', 1, 'old', now() - interval '2 hours')
      `)

      await adsLeadRolloutRepository.recordHeartbeat({
        nodeId: "builder:a",
        kind: "builder",
        protocol: 2,
        processId: "a",
        scannerReady: false,
      })
      const [first] = await rows(
        sql`SELECT "firstProtocol1At" FROM "AdsLeadRollout" WHERE "id" = 1`,
      )
      await adsLeadRolloutRepository.recordHeartbeat({
        nodeId: "builder:a",
        kind: "builder",
        protocol: 2,
        processId: "a",
        scannerReady: false,
      })
      const [second] = await rows(
        sql`SELECT "firstProtocol1At" FROM "AdsLeadRollout" WHERE "id" = 1`,
      )

      expect(first?.firstProtocol1At).not.toBeNull()
      expect(second?.firstProtocol1At).toEqual(first?.firstProtocol1At)
      const nodes = await rows(sql`SELECT "nodeId" FROM "AdsLeadRolloutNode"`)
      expect(nodes).toEqual([{ nodeId: "builder:a" }])
    })
  })

  describe("rollout controller", () => {
    const consumers = (pid = "worker-1") => ({
      integration: [`prefix:w:leadProtocol=2;pid=${pid}`],
      intake: [`prefix:w:leadProtocol=2;pid=${pid}`],
      schedule: [`prefix:w:leadProtocol=2;pid=${pid}`],
    })

    /** Everything the flip needs: a fresh builder, a fresh worker that runs the scanner, the previous release seen. */
    const makeFlippable = async () => {
      await adsLeadRolloutRepository.recordHeartbeat({
        nodeId: "builder:b1",
        kind: "builder",
        protocol: 2,
        processId: "b1",
        scannerReady: false,
      })
      await adsLeadRolloutRepository.recordHeartbeat({
        nodeId: "worker:worker-1",
        kind: "worker",
        protocol: 2,
        processId: "worker-1",
        scannerReady: true,
      })
    }

    const run = (
      overrides: { consumers?: ReturnType<typeof consumers> | "throws" } = {},
    ) =>
      runAdsLeadRolloutController({
        ingressReady: true,
        discoverConsumers: () =>
          overrides.consumers === "throws"
            ? Promise.reject(new Error("redis down"))
            : Promise.resolve(overrides.consumers ?? consumers()),
      })

    const mode = async () =>
      (await rows(sql`SELECT "mode" FROM "AdsLeadRollout" WHERE "id" = 1`))[0]
        ?.mode

    test("never flips while the ingress is not ready, even with every other condition met", async () => {
      await makeFlippable()

      const decision = await runAdsLeadRolloutController({
        ingressReady: false,
        discoverConsumers: () => Promise.resolve(consumers()),
      })

      expect(decision).toEqual({
        kind: "refused",
        reasons: ["ingressNotBuilt"],
      })
      expect(await mode()).toBe("legacy")
    })

    test("flips by default now that the ingress is built", async () => {
      await makeFlippable()

      await expect(
        runAdsLeadRolloutController({
          discoverConsumers: () => Promise.resolve(consumers()),
        }),
      ).resolves.toEqual({ kind: "flipped" })
    })

    test("flips once: receipts mode, a 15 minute quiet period, the processing floor raised", async () => {
      await makeFlippable()

      await expect(run()).resolves.toEqual({ kind: "flipped" })

      const [row] = await rows(sql`
        SELECT "mode", "capabilities", "everEnabledAt" IS NOT NULL AS "enabled",
          extract(epoch FROM "quietUntil" - now()) AS "quietSeconds"
        FROM "AdsLeadRollout" WHERE "id" = 1
      `)
      expect(row).toMatchObject({
        mode: "receipts",
        enabled: true,
        capabilities: { receiptAcceptance: 1, processing: 2, maintenance: 1 },
      })
      expect(Number(row?.quietSeconds)).toBeGreaterThan(14 * 60)
      expect(Number(row?.quietSeconds)).toBeLessThanOrEqual(15 * 60)
      await expect(run()).resolves.toEqual({
        kind: "unchanged",
        reason: "alreadyEnabled",
      })
    })

    test.each([
      [
        "no builder heartbeat",
        async () =>
          db.execute(
            sql`DELETE FROM "AdsLeadRolloutNode" WHERE "kind" = 'builder'`,
          ),
        "noBuilderHeartbeat",
      ],
      [
        "a process of the old protocol heard from recently",
        async () =>
          adsLeadRolloutRepository.recordHeartbeat({
            nodeId: "worker:old",
            kind: "worker",
            protocol: 1,
            processId: "old",
            scannerReady: false,
          }),
        "oldProtocolNode",
      ],
      [
        "legacy rows with no sign the previous release ever ran",
        async () => {
          await setRollout(sql`"firstProtocol1At" = NULL`)
          await facebookLeadAdsLeadService.claim({
            automationId,
            workspaceId,
            leadgenId: nextLeadgenId(),
            formId: "f",
            route,
          })
          // The heartbeat of `makeFlippable` would stamp it again, so stamp it away last.
        },
        "deployPreviousReleaseFirst",
      ],
      [
        "a row written by pre-compatibility code in the last 10 minutes",
        async () =>
          db.execute(sql`
            INSERT INTO "FacebookLeadAdsLead" ("id", "automationId", "leadgenId")
            VALUES (${String(Date.now())}::bigint, ${automationId}::bigint, ${nextLeadgenId()})
          `),
        "recentOldWriter",
      ],
    ])("refuses with %s", async (_name, arrange, reason) => {
      await makeFlippable()
      await arrange()
      if (reason === "deployPreviousReleaseFirst") {
        await setRollout(sql`"firstProtocol1At" = NULL`)
      }

      const decision = await run()

      expect(decision.kind).toBe("refused")
      expect((decision as { reasons: string[] }).reasons).toContain(reason)
      expect(await mode()).toBe("legacy")
    })

    test.each([
      [
        "a consumer whose pid has no heartbeat",
        { consumers: consumers("ghost") },
      ],
      [
        "empty discovery",
        { consumers: { integration: [], schedule: [], intake: [] } },
      ],
      [
        "no consumer of the intake queue",
        { consumers: { ...consumers(), intake: [] } },
      ],
      ["failed discovery", { consumers: "throws" as const }],
    ])("fails closed on %s", async (_name, overrides) => {
      await makeFlippable()

      const decision = await run(overrides)

      expect(decision).toEqual({
        kind: "refused",
        reasons: ["consumersNotDiscovered"],
      })
    })

    test("a fresh install (no legacy rows, no previous release seen) flips", async () => {
      await makeFlippable()
      await setRollout(sql`"firstProtocol1At" = NULL`)

      await expect(run()).resolves.toEqual({ kind: "flipped" })
    })

    test("a stored hold, the env hold and the disabled switch each stop it", async () => {
      await makeFlippable()
      await setRollout(sql`"hold" = true`)
      await expect(run()).resolves.toEqual({
        kind: "refused",
        reasons: ["hold"],
      })
      await setRollout(sql`"hold" = false`)

      vi.stubEnv("ADS_LEADS_ROLLOUT_HOLD", "true")
      await expect(run()).resolves.toEqual({
        kind: "refused",
        reasons: ["hold"],
      })
      vi.unstubAllEnvs()

      vi.stubEnv("ADS_LEADS_DISABLED", "true")
      await expect(run()).resolves.toEqual({
        kind: "unchanged",
        reason: "disabled",
      })
      vi.unstubAllEnvs()
      expect(await mode()).toBe("legacy")
    })

    test("the way back holds the rollout, returns to the first processor and reports what is unfinished", async () => {
      await makeFlippable()
      await run()
      await setRollout(sql`"quietUntil" = NULL`)
      const waiting = await receipt()
      const retryable = await receipt()
      await makeDue(retryable.id)
      const lease = await claimLease(retryable.id)
      await adsLeadReceiptService.markRetryable(lease, "graph:2")
      // A retryable failure counts however far away its next attempt is.
      expect(Number((await lead(retryable.id)).attempts)).toBe(1)

      const drain = await holdAdsLeadRollout("test")

      expect(await mode()).toBe("legacy")
      expect(drain).toEqual({ inFlight: 1, retryable: 1, leased: 0 })
      expect((await lead(waiting.id)).state).toBe("received")
      await expect(run()).resolves.toEqual({
        kind: "refused",
        reasons: ["hold"],
      })
    })

    test("the cutoff is exact: the way back waits for an acceptance in flight and then nothing is accepted", async () => {
      await setRollout(sql`"mode" = 'receipts'`)
      let returned = false
      let hold: Promise<unknown> = Promise.resolve()
      await db.transaction(async (tx) => {
        // An acceptance holds the rollout row FOR SHARE until it commits.
        await adsLeadRolloutRepository.readForShare(tx)
        hold = holdAdsLeadRollout("cutoff").then(() => {
          returned = true
        })
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(returned).toBe(false)
      })
      await hold

      const leadgenId = nextLeadgenId()
      await expect(
        facebookLeadAdsLeadService.acceptReceipt({
          workspaceId,
          leadgenId,
          formId: "f",
          route,
          state: "received",
          onlyInReceiptsMode: true,
        }),
      ).resolves.toMatchObject({ stored: false })
      expect(
        await rows(
          sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}`,
        ),
      ).toHaveLength(0)
    })
  })

  describe("drain", () => {
    test("an erased row is final: it does not count as unfinished", async () => {
      const { id } = await receipt()
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "answers" = NULL, "erasedAt" = now() WHERE "id" = ${id}::bigint
      `)

      expect(await adsLeadRolloutRepository.drainStatus()).toEqual({
        inFlight: 0,
        retryable: 0,
        leased: 0,
      })
    })
  })

  describe("quiet period", () => {
    test("a receipt accepted inside it waits for its end and cannot be claimed before", async () => {
      await setRollout(
        sql`"mode" = 'receipts', "quietUntil" = now() + interval '10 minutes'`,
      )
      const { id } = await receipt()

      const [stored] = await rows(sql`
        SELECT extract(epoch FROM "nextAttemptAt" - now()) AS "seconds" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint
      `)
      expect(Number(stored?.seconds)).toBeGreaterThan(9 * 60)
      expect(await adsLeadReceiptService.listDue(10)).toEqual([])

      // A worker of the compatibility release inserts a row that is due at once; the claim still waits.
      await makeDue(id)
      await expect(adsLeadReceiptService.claim(id)).resolves.toEqual({
        kind: "waiting",
      })
      expect((await lead(id)).state).toBe("received")

      await setRollout(sql`"quietUntil" = now() - interval '1 second'`)
      await makeDue(id)
      await expect(adsLeadReceiptService.claim(id)).resolves.toMatchObject({
        kind: "claimed",
      })
    })
  })

  describe("leased processing", () => {
    test("claim takes one lease; a second claim skips; a lease that expired is taken over and the old holder is fenced", async () => {
      const { id } = await receipt()
      const first = await claimLease(id)

      expect(first.attempts).toBe(1)
      await expect(adsLeadReceiptService.claim(id)).resolves.toEqual({
        kind: "skipped",
      })

      await expireLease(id)
      const second = await claimLease(id)
      expect(second.attempts).toBe(2)
      await expect(
        adsLeadReceiptService.storeFetched(first, {
          answers: [],
          submittedAt: null,
        }),
      ).rejects.toBeInstanceOf(AdsLeadLeaseLostError)
      await expect(
        adsLeadReceiptService.complete(first, { matchedAutomationId: null }),
      ).rejects.toBeInstanceOf(AdsLeadLeaseLostError)
      await expect(
        adsLeadReceiptService.assertHeld(second),
      ).resolves.toBeUndefined()
    })

    test("an erasure that lands while a lease is held fences every later write", async () => {
      const { id } = await receipt()
      const lease = await claimLease(id)

      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "answers" = NULL, "erasedAt" = now() WHERE "id" = ${id}::bigint
      `)

      await expect(
        adsLeadReceiptService.storeFetched(lease, {
          answers: [{ name: "email" }],
          submittedAt: null,
        }),
      ).rejects.toBeInstanceOf(AdsLeadLeaseLostError)
      expect((await lead(id)).answers).toBeNull()
    })

    test("a tombstone ends the lead at claim: scrubbed, never processed", async () => {
      const { id, leadgenId } = await receipt()
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "answers" = '[{"name":"email"}]'::jsonb WHERE "id" = ${id}::bigint
      `)
      await db.execute(sql`
        INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
        VALUES (${workspaceId}::bigint, 'meta', ${leadgenId})
      `)

      await expect(adsLeadReceiptService.claim(id)).resolves.toEqual({
        kind: "erased",
      })

      const row = await lead(id)
      expect(row.answers).toBeNull()
      expect(row.erasedAt).not.toBeNull()
      expect(await adsLeadReceiptService.listDue(10)).toEqual([])
    })

    test("completion is idempotent: the counter, the history row and the event are written once", async () => {
      const { id } = await receipt()
      const lease = await claimLease(id)
      await adsLeadReceiptService.complete(lease, {
        matchedAutomationId: automationId,
        formName: "Form",
      })
      // A retry of the same lead (here: put back as if its first completion had been lost).
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "state" = 'partial', "nextAttemptAt" = now() - interval '1 second'
        WHERE "id" = ${id}::bigint
      `)
      const again = await claimLease(id)
      await adsLeadReceiptService.complete(again, {
        matchedAutomationId: automationId,
      })

      const row = await lead(id)
      expect(row).toMatchObject({
        state: "ready",
        matchedAutomationId: automationId,
        automationId: null,
      })
      const [counter] = await rows(
        sql`SELECT "leadsHandledCount" FROM "FacebookLeadAdsAutomation" WHERE "id" = ${automationId}::bigint`,
      )
      expect(Number(counter?.leadsHandledCount)).toBe(1)
      const events = await rows(
        sql`SELECT "kind", "version", "payload" FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
      )
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ kind: "received", version: 1 })
      expect(JSON.stringify(events[0]?.payload)).not.toContain("answers")
      expect(
        await rows(
          sql`SELECT 1 FROM "AdsLeadStatusChange" WHERE "leadId" = ${id}::bigint`,
        ),
      ).toHaveLength(1)
    })

    test("the processing floor of the rollout refuses a process that speaks an older protocol", async () => {
      const { id } = await receipt()
      await setRollout(
        sql`"capabilities" = jsonb_build_object('receiptAcceptance', 1, 'processing', ${ADS_LEAD_PROTOCOL + 1}::int, 'maintenance', 1)`,
      )

      await expect(adsLeadReceiptService.claim(id)).resolves.toEqual({
        kind: "refused",
      })
    })

    test("a mapped field is reserved once and given back when it could not be applied", async () => {
      const { id } = await receipt()
      const lease = await claimLease(id)

      const input = "email"
      await expect(
        adsLeadReceiptService.reserveMappingField(lease, input),
      ).resolves.toBe(true)
      await expect(
        adsLeadReceiptService.reserveMappingField(lease, input),
      ).resolves.toBe(false)
      await adsLeadReceiptService.releaseMappingField(lease, "email")
      await expect(
        adsLeadReceiptService.reserveMappingField(lease, input),
      ).resolves.toBe(true)
    })
  })

  describe("arbitration against the first processor", () => {
    /** The first processor's attempt for a lead, then the receipt of the same lead in receipts mode. */
    const legacyThenReceipt = async () => {
      const leadgenId = nextLeadgenId()
      const claim = await facebookLeadAdsLeadService.claim({
        automationId,
        workspaceId,
        leadgenId,
        formId: "f",
        route,
      })
      if (claim.kind !== "claimed") {
        throw new Error("expected a legacy claim")
      }
      await setRollout(sql`"mode" = 'receipts'`)
      await facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId,
        formId: "f",
        route,
        state: "received",
        onlyInReceiptsMode: true,
      })
      const [row] = await rows(sql`
        SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId} AND "state" = 'received'
      `)
      return { legacyId: claim.id, receiptId: row?.id as string }
    }

    test("a lead the first processor finished is a duplicate: ready, not processed again", async () => {
      const { legacyId, receiptId } = await legacyThenReceipt()
      await facebookLeadAdsLeadService.markAttemptDone({ id: legacyId })

      await expect(adsLeadReceiptService.claim(receiptId)).resolves.toEqual({
        kind: "handled",
      })

      expect(await lead(receiptId)).toMatchObject({
        state: "ready",
        duplicateOf: legacyId,
      })
    })

    test("a flip during an attempt in flight: the receipt waits for the heartbeat, then takes over a dead attempt", async () => {
      const { legacyId, receiptId } = await legacyThenReceipt()

      await expect(adsLeadReceiptService.claim(receiptId)).resolves.toEqual({
        kind: "waiting",
      })
      const waiting = await lead(receiptId)
      expect(new Date(waiting.nextAttemptAt as Date).getTime()).toBeGreaterThan(
        Date.now() + 4 * 60_000,
      )

      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "legacyHeartbeatAt" = now() - interval '10 minutes' WHERE "id" = ${legacyId}::bigint
      `)
      await makeDue(receiptId)
      await expect(
        adsLeadReceiptService.claim(receiptId),
      ).resolves.toMatchObject({ kind: "claimed" })
      expect((await lead(legacyId)).legacySupersededAt).not.toBeNull()
    })

    test("a legacy attempt that failed and released its claim leaves the lead to the receipt", async () => {
      const { legacyId, receiptId } = await legacyThenReceipt()
      await facebookLeadAdsLeadService.release({ id: legacyId })

      await expect(
        adsLeadReceiptService.claim(receiptId),
      ).resolves.toMatchObject({ kind: "claimed" })
    })
  })

  describe("failure classes", () => {
    test("a retryable failure backs off, doubles on the next, and is retried only when due", async () => {
      const { id } = await receipt()
      await adsLeadReceiptService.markRetryable(await claimLease(id), "graph:2")
      const first = await lead(id)
      expect(first).toMatchObject({
        state: "failed",
        failureClass: "retryable",
        failureReason: "graph:2",
      })
      const firstWait =
        new Date(first.nextAttemptAt as Date).getTime() - Date.now()
      expect(firstWait).toBeGreaterThan(20_000)
      expect(await adsLeadReceiptService.listDue(10)).toEqual([])

      await makeDue(id)
      await adsLeadReceiptService.markRetryable(await claimLease(id), "graph:2")
      const secondWait =
        new Date((await lead(id)).nextAttemptAt as Date).getTime() - Date.now()
      expect(secondWait).toBeGreaterThan(firstWait * 1.5)
      await makeDue(id)
      expect(await adsLeadReceiptService.listDue(10)).toEqual([
        { id, workspaceId },
      ])
    })

    test("a lead that could not be read stays retryable until the retry window has closed", async () => {
      const { id } = await receipt()
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "receivedAt" = now() - interval '100 days' WHERE "id" = ${id}::bigint
      `)

      await adsLeadReceiptService.markRetryable(
        await claimLease(id),
        "graph:100",
      )

      expect(await lead(id)).toMatchObject({
        state: "failed",
        failureClass: "permanent",
        failureReason: "retryWindowClosed",
        nextAttemptAt: null,
      })
    })

    test("permanent, quarantined, erased and ready rows are never due", async () => {
      const permanent = await receipt()
      await adsLeadReceiptService.markPermanent(
        await claimLease(permanent.id),
        "rebound",
      )
      const quarantined = await receipt("quarantined")
      const ready = await receipt()
      await adsLeadReceiptService.complete(await claimLease(ready.id), {
        matchedAutomationId: null,
      })
      const erased = await receipt()
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "erasedAt" = now() WHERE "id" = ${erased.id}::bigint`,
      )
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "nextAttemptAt" = now() - interval '1 hour'`,
      )

      expect(await adsLeadReceiptService.listDue(10)).toEqual([])
      expect((await lead(permanent.id)).failureClass).toBe("permanent")
      expect((await lead(quarantined.id)).state).toBe("quarantined")
    })

    test("a mapping failure keeps the lead partial and names the field; a blocked owner is deferred without an attempt", async () => {
      const { id } = await receipt()
      await adsLeadReceiptService.markPartial(await claimLease(id), "email")
      expect(await lead(id)).toMatchObject({
        state: "partial",
        failureClass: "retryable",
        failureReason: "mapping:email",
        steps: { mappingFailures: 1 },
      })

      await makeDue(id)
      await adsLeadReceiptService.deferBlocked(id)
      const deferred = await lead(id)
      expect(deferred.attempts).toBe(1)
      expect(
        new Date(deferred.nextAttemptAt as Date).getTime(),
      ).toBeGreaterThan(Date.now() + 10 * 60_000)
    })
  })

  describe("receipt acceptance returns the receipt to bring forward", () => {
    const accept = (
      leadgenId: string,
      state: "received" | "quarantined" = "received",
    ) =>
      facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId,
        formId: "f",
        route,
        state,
        onlyInReceiptsMode: false,
      })

    test("a new receipt and its redelivery name the same row; a quarantined or erased lead names none", async () => {
      const leadgenId = nextLeadgenId()

      const first = await accept(leadgenId)
      const again = await accept(leadgenId)
      const quarantined = await accept(nextLeadgenId(), "quarantined")
      const erasedId = nextLeadgenId()
      await db.execute(sql`
        INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId") VALUES (${workspaceId}::bigint, 'meta', ${erasedId})
      `)
      const erased = await accept(erasedId)

      expect(first.receiptId).toEqual(expect.any(String))
      expect(again).toEqual(first)
      expect(quarantined).toEqual({ stored: true, receiptId: null })
      expect(erased).toEqual({ stored: true, receiptId: null })
    })

    test("a recovered quarantined row is the receipt to bring forward", async () => {
      const { id, leadgenId } = await receipt("quarantined")
      await setRollout(sql`"mode" = 'receipts'`)

      await expect(accept(leadgenId)).resolves.toEqual({
        stored: true,
        receiptId: id,
      })
    })
  })

  describe("quarantine", () => {
    test("a delivery the current binding vouches for recovers the quarantined row in place, in receipts mode only", async () => {
      const { id, leadgenId } = await receipt("quarantined")
      const redeliver = () =>
        facebookLeadAdsLeadService.acceptReceipt({
          workspaceId,
          leadgenId,
          formId: "f",
          route,
          state: "received",
          onlyInReceiptsMode: false,
        })

      await redeliver()
      expect((await lead(id)).state).toBe("quarantined")

      await setRollout(sql`"mode" = 'receipts'`)
      await redeliver()

      expect(await lead(id)).toMatchObject({
        state: "received",
        recovered: true,
      })
      expect(
        await rows(
          sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}`,
        ),
      ).toHaveLength(1)
    })

    test("an erased lead is not recovered", async () => {
      const { id, leadgenId } = await receipt("quarantined")
      await db.execute(sql`
        INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId") VALUES (${workspaceId}::bigint, 'meta', ${leadgenId})
      `)
      await setRollout(sql`"mode" = 'receipts'`)

      await facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId,
        formId: "f",
        route,
        state: "received",
        onlyInReceiptsMode: true,
      })

      expect((await lead(id)).state).toBe("quarantined")
    })

    test("discard clears the answers, is repeatable, and a redelivery does not revive it", async () => {
      const { id, leadgenId } = await receipt("quarantined")
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "answers" = '[{"name":"email"}]'::jsonb WHERE "id" = ${id}::bigint`,
      )

      await expect(
        facebookLeadAdsLeadService.discardQuarantinedLead({
          workspaceId,
          leadId: id,
        }),
      ).resolves.toEqual({ leadId: id })
      await expect(
        facebookLeadAdsLeadService.discardQuarantinedLead({
          workspaceId,
          leadId: id,
        }),
      ).resolves.toEqual({ leadId: id })
      expect(await lead(id)).toMatchObject({
        state: "failed",
        failureClass: "permanent",
        failureReason: "discarded",
        answers: null,
      })

      await setRollout(sql`"mode" = 'receipts'`)
      await facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId,
        formId: "f",
        route,
        state: "received",
        onlyInReceiptsMode: true,
      })
      expect((await lead(id)).state).toBe("failed")
      expect(await adsLeadReceiptService.listDue(10)).toEqual([])
    })

    test("discard refuses a lead that is not quarantined and a lead of another workspace", async () => {
      const received = await receipt()
      const foreign = await receipt("quarantined", otherWorkspaceId)

      await expect(
        facebookLeadAdsLeadService.discardQuarantinedLead({
          workspaceId,
          leadId: received.id,
        }),
      ).rejects.toMatchObject({
        code: "adsLeadNotQuarantined",
        httpStatusCode: 409,
      })
      await expect(
        facebookLeadAdsLeadService.discardQuarantinedLead({
          workspaceId,
          leadId: foreign.id,
        }),
      ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
      expect((await lead(foreign.id)).state).toBe("quarantined")
    })
  })

  describe("identity repairs", () => {
    const identityRows = (leadgenId: string) =>
      rows(
        sql`SELECT "contactId"::text AS "contactId" FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId}`,
      )

    test("identity backfill records every linked lead once, finishes after a clean pass, and is repeatable", async () => {
      const contactId = await insertContact()
      const leadgenId = nextLeadgenId()
      const claim = await facebookLeadAdsLeadService.claim({
        automationId,
        workspaceId,
        leadgenId,
        formId: "f",
        route,
      })
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead" SET "contactId" = ${contactId}::bigint WHERE "id" = ${(claim as { id: string }).id}::bigint
      `)

      const first = await runAdsLeadIdentityBackfill({
        maxMilliseconds: 10_000,
      })
      expect(first).toEqual({ done: false, inserted: 1 })
      expect(await identityRows(leadgenId)).toEqual([{ contactId }])

      expect(
        await runAdsLeadIdentityBackfill({ maxMilliseconds: 10_000 }),
      ).toEqual({ done: true, inserted: 0 })
      expect(
        await runAdsLeadIdentityBackfill({ maxMilliseconds: 10_000 }),
      ).toEqual({ done: true, inserted: 0 })
    })

    test("erasure reconcile tombstones and scrubs the identity of a contact that is gone, and leaves a live contact alone", async () => {
      const liveContact = await insertContact()
      const goneContact = "9000000000000001"
      const goneLead = nextLeadgenId()
      const liveLead = nextLeadgenId()
      for (const [leadgenId, contactId] of [
        [goneLead, goneContact],
        [liveLead, liveContact],
      ] as const) {
        await db.execute(sql`
          INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
          VALUES (${workspaceId}::bigint, 'meta', ${leadgenId}, ${contactId}::bigint)
        `)
        await db.execute(sql`
          INSERT INTO "FacebookLeadAdsLead" ("id", "workspaceId", "network", "leadgenId", "state", "answers")
          VALUES (${String(Date.now() + Math.floor(Math.random() * 1_000_000))}::bigint, ${workspaceId}::bigint, 'meta', ${leadgenId}, 'ready', '[{"name":"email"}]'::jsonb)
        `)
      }

      const result = await runAdsLeadErasureReconcile({
        maxMilliseconds: 10_000,
      })

      expect(result.erasedContacts).toBe(1)
      expect(await identityRows(goneLead)).toEqual([])
      expect(await identityRows(liveLead)).toEqual([{ contactId: liveContact }])
      expect(
        await rows(
          sql`SELECT 1 FROM "AdsLeadErasure" WHERE "leadgenId" = ${goneLead}`,
        ),
      ).toHaveLength(1)
      const [scrubbed] = await rows(
        sql`SELECT "answers", "erasedAt" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${goneLead}`,
      )
      expect(scrubbed?.answers).toBeNull()
      expect(scrubbed?.erasedAt).not.toBeNull()
      const [kept] = await rows(
        sql`SELECT "answers", "erasedAt" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${liveLead}`,
      )
      expect(kept?.answers).not.toBeNull()
      expect(kept?.erasedAt).toBeNull()
    })

    test("erasure reconcile walks identities in numeric key order across batches, ids of different lengths included", async () => {
      const workspaces = [
        "9000000000000005",
        "10000000000000002",
        "9000000000000007",
      ]
      for (const [index, otherWorkspace] of workspaces.entries()) {
        const leadgenId = `${nextLeadgenId()}-${index}`
        await db.execute(sql`
          INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
          VALUES (${otherWorkspace}::bigint, 'meta', ${leadgenId}, ${String(9_100_000_000_000_000n + BigInt(index))}::bigint)
        `)
      }

      const result = await runAdsLeadErasureReconcile({
        maxMilliseconds: 10_000,
        batchSize: 1,
      })

      expect(result.erasedContacts).toBeGreaterThanOrEqual(3)
      expect(
        await rows(
          sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "contactId" >= 9100000000000000 AND "contactId" <= 9100000000000002`,
        ),
      ).toHaveLength(0)
    })
  })
})
