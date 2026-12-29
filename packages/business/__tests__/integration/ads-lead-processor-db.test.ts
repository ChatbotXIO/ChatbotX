// @vitest-environment node

/**
 * The first lead processor's handover and identity rules on the production service methods,
 * against real PostgreSQL: the claim transaction (both modes, tombstone, any-engine dedupe),
 * the arbitration of a stale / fresh / finished attempt (including losing the conditional
 * supersede to a concurrent completion or a renewed heartbeat), the identity link of a
 * contact (erased, deleted meanwhile) and the lock order against a concurrent erasure.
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
  ? await createThrowawayDatabase(serverUrl, "business_processor")
  : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const route = {
  integrationType: "messenger",
  integrationIdentifier: "page",
  pageId: "page",
  formId: "f",
}

describe.skipIf(!throwaway)(
  "ads lead processor (production paths)",
  async () => {
    const { db, sql } = await import("@chatbotx.io/database/client")
    const { facebookLeadAdsLeadService, AdsLeadErasedError } = await import(
      "../../src/facebook-lead-ads-automation/service"
    )
    const { adsLeadErasureRepository, adsLeadIdentityRepository } =
      await import("@chatbotx.io/database/repositories/ads-lead")

    let workspaceId: string
    let automationId: string
    let leadSequence = 0
    const nextLeadgenId = () => `lead-${Date.now()}-${++leadSequence}`
    const identityOf = (leadgenId: string) => ({
      workspaceId,
      network: "meta",
      leadgenId,
    })

    const rows = async (text: ReturnType<typeof sql>) =>
      (await db.execute<Record<string, unknown>>(text)).rows

    const insertContact = async (): Promise<string> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      return contact?.id ?? ""
    }

    const claim = (leadgenId: string) =>
      facebookLeadAdsLeadService.claim({
        automationId,
        workspaceId,
        leadgenId,
        formId: "f",
        route,
      })

    const claimed = async (leadgenId: string): Promise<string> => {
      const result = await claim(leadgenId)
      if (result.kind !== "claimed") {
        throw new Error(`expected a claim, got ${result.kind}`)
      }
      return result.id
    }

    const setMode = (mode: "legacy" | "receipts") =>
      db.execute(
        sql`UPDATE "AdsLeadRollout" SET "mode" = ${mode} WHERE "id" = 1`,
      )

    const tombstone = (leadgenId: string) =>
      db.execute(sql`
      INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
      VALUES (${workspaceId}::bigint, 'meta', ${leadgenId})
    `)

    const arbitrate = (leadgenId: string) =>
      db.transaction((tx) =>
        facebookLeadAdsLeadService.arbitrateLegacyAttempt(
          identityOf(leadgenId),
          tx,
        ),
      )

    const ageHeartbeat = (id: string, interval: string) =>
      db.execute(sql`
      UPDATE "FacebookLeadAdsLead" SET "legacyHeartbeatAt" = now() - ${interval}::interval
      WHERE "id" = ${id}::bigint
    `)

    beforeEach(async () => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await db
        .insert(userModel)
        .values({ email: `ads-lead-proc-${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: `lead-proc-${suffix}`, ownerId: user?.id as string })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace?.id as string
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
      await setMode("legacy")
    })

    afterAll(async () => {
      await db.$client.end()
      await throwaway?.drop()
    })

    describe("claim", () => {
      test("stamps the protocol, workspace and a first heartbeat; a redelivery is skipped", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)

        const [row] = await rows(sql`
        SELECT "engineProtocol", "workspaceId", "network", "state", "legacyHeartbeatAt" IS NOT NULL AS "beating",
          "legacyDoneAt", "legacySupersededAt"
        FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint
      `)
        expect(row).toMatchObject({
          engineProtocol: 1,
          workspaceId,
          network: "meta",
          state: "legacy",
          beating: true,
          legacyDoneAt: null,
          legacySupersededAt: null,
        })
        await expect(claim(leadgenId)).resolves.toEqual({ kind: "skipped" })
      })

      test("an erased lead is skipped, not raised by the guard trigger", async () => {
        const leadgenId = nextLeadgenId()
        await tombstone(leadgenId)

        await expect(claim(leadgenId)).resolves.toEqual({ kind: "skipped" })
        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}`,
          ),
        ).toHaveLength(0)
      })

      test("a lead any other engine already holds is skipped", async () => {
        const leadgenId = nextLeadgenId()
        await facebookLeadAdsLeadService.acceptReceipt({
          workspaceId,
          leadgenId,
          formId: "f",
          route,
          state: "received",
          onlyInReceiptsMode: false,
        })

        await expect(claim(leadgenId)).resolves.toEqual({ kind: "skipped" })
      })

      test("in receipts mode the same transaction stores a receipt instead of an attempt", async () => {
        const leadgenId = nextLeadgenId()
        await setMode("receipts")

        await expect(claim(leadgenId)).resolves.toEqual({ kind: "receipt" })

        const [row] = await rows(sql`
        SELECT "state", "automationId", "workspaceId", "nextAttemptAt" IS NOT NULL AS "due"
        FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}
      `)
        expect(row).toMatchObject({
          state: "received",
          automationId: null,
          workspaceId,
          due: true,
        })
      })

      test("in receipts mode an erased lead stores nothing and a duplicate stores one row", async () => {
        await setMode("receipts")
        const erased = nextLeadgenId()
        const duplicate = nextLeadgenId()
        await tombstone(erased)

        await claim(erased)
        await Promise.all([
          claim(duplicate),
          claim(duplicate),
          claim(duplicate),
        ])

        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${erased}`,
          ),
        ).toHaveLength(0)
        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${duplicate}`,
          ),
        ).toHaveLength(1)
      })

      test("a flip to receipts waits for a claim in flight, so no attempt starts after it", async () => {
        const leadgenId = nextLeadgenId()
        let flipped = false
        let flip: Promise<void> = Promise.resolve()
        await db.transaction(async (tx) => {
          // A claim transaction holds the rollout row FOR SHARE until it commits.
          await tx.execute(
            sql`SELECT 1 FROM "AdsLeadRollout" WHERE "id" = 1 FOR SHARE`,
          )
          flip = db
            .execute(
              sql`UPDATE "AdsLeadRollout" SET "mode" = 'receipts' WHERE "id" = 1`,
            )
            .then(() => {
              flipped = true
            })
          await new Promise((resolve) => setTimeout(resolve, 200))
          expect(flipped).toBe(false)
        })
        await flip
        expect(flipped).toBe(true)
        // After the flip every claim is a receipt.
        await expect(claim(leadgenId)).resolves.toEqual({ kind: "receipt" })
      })
    })

    describe("receipts of unverified deliveries", () => {
      test("a quarantined row is stored in legacy mode once per identity; the receipts-only form stores nothing in legacy mode", async () => {
        const leadgenId = nextLeadgenId()
        const input = {
          workspaceId,
          leadgenId,
          formId: "f",
          route: { ...route, scopeUnstamped: true },
          state: "quarantined" as const,
        }

        await expect(
          facebookLeadAdsLeadService.acceptReceipt({
            ...input,
            onlyInReceiptsMode: true,
          }),
        ).resolves.toMatchObject({ stored: false })
        await facebookLeadAdsLeadService.acceptReceipt({
          ...input,
          onlyInReceiptsMode: false,
        })
        await facebookLeadAdsLeadService.acceptReceipt({
          ...input,
          onlyInReceiptsMode: false,
        })

        const stored = await rows(sql`
        SELECT "state", "nextAttemptAt", "route" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId}
      `)
        expect(stored).toHaveLength(1)
        expect(stored[0]).toMatchObject({
          state: "quarantined",
          nextAttemptAt: null,
        })
      })
    })

    describe("arbitration of the first processor's attempt", () => {
      test("no legacy row: process", async () => {
        await expect(arbitrate(nextLeadgenId())).resolves.toEqual({
          decision: "process",
        })
      })

      test("a finished attempt is handled", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await facebookLeadAdsLeadService.markAttemptDone({ id })

        await expect(arbitrate(leadgenId)).resolves.toEqual({
          decision: "handled",
          legacyRowId: expect.any(String),
        })
      })

      test("a row from code that predates the markers is handled", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await db.execute(
          sql`UPDATE "FacebookLeadAdsLead" SET "engineProtocol" = NULL, "legacyHeartbeatAt" = NULL WHERE "id" = ${id}::bigint`,
        )

        await expect(arbitrate(leadgenId)).resolves.toEqual({
          decision: "handled",
          legacyRowId: expect.any(String),
        })
      })

      test("a fresh heartbeat: wait until it would go stale; nothing is superseded", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await ageHeartbeat(id, "4 minutes")

        const result = await arbitrate(leadgenId)

        expect(result.decision).toBe("wait")
        if (result.decision === "wait") {
          const secondsLeft = (result.until.getTime() - Date.now()) / 1000
          expect(secondsLeft).toBeGreaterThan(30)
          expect(secondsLeft).toBeLessThanOrEqual(65)
        }
        const [row] = await rows(
          sql`SELECT "legacySupersededAt" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        )
        expect(row?.legacySupersededAt).toBeNull()
      })

      test("a stale heartbeat: superseded and processed; the attempt then finds itself fenced", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await ageHeartbeat(id, "6 minutes")

        await expect(arbitrate(leadgenId)).resolves.toEqual({
          decision: "process",
        })

        expect(await facebookLeadAdsLeadService.isAttemptCurrent({ id })).toBe(
          false,
        )
        // Its final marker is refused, and a second arbitration processes again without a new supersede.
        await facebookLeadAdsLeadService.markAttemptDone({ id })
        const [row] = await rows(
          sql`SELECT "legacyDoneAt" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        )
        expect(row?.legacyDoneAt).toBeNull()
        await expect(arbitrate(leadgenId)).resolves.toEqual({
          decision: "process",
        })
      })

      test("a stale row whose attempt completes during the supersede is re-read as handled, not processed", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await ageHeartbeat(id, "6 minutes")

        const finish = await holdTransaction(async (tx) => {
          await tx.execute(
            sql`UPDATE "FacebookLeadAdsLead" SET "legacyDoneAt" = now() WHERE "id" = ${id}::bigint`,
          )
        })
        const racing = arbitrate(leadgenId)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await finish()

        await expect(racing).resolves.toMatchObject({ decision: "handled" })
      })

      test("a stale row whose heartbeat is renewed during the supersede is re-read as alive: wait", async () => {
        const leadgenId = nextLeadgenId()
        const id = await claimed(leadgenId)
        await ageHeartbeat(id, "6 minutes")

        const renew = await holdTransaction(async (tx) => {
          await tx.execute(
            sql`UPDATE "FacebookLeadAdsLead" SET "legacyHeartbeatAt" = now() WHERE "id" = ${id}::bigint`,
          )
        })
        const racing = arbitrate(leadgenId)
        await new Promise((resolve) => setTimeout(resolve, 200))
        await renew()

        expect((await racing).decision).toBe("wait")
        const [row] = await rows(
          sql`SELECT "legacySupersededAt" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        )
        expect(row?.legacySupersededAt).toBeNull()
      })
    })

    /** Runs `work` in a transaction that stays open until the returned function commits it. */
    const holdTransaction = async (
      work: (
        tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      ) => Promise<void>,
    ): Promise<() => Promise<void>> => {
      let commit: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        commit = resolve
      })
      let ready: () => void = () => undefined
      const worked = new Promise<void>((resolve) => {
        ready = resolve
      })
      const finished = db.transaction(async (tx) => {
        await work(tx)
        ready()
        await gate
      })
      await worked
      return async () => {
        commit()
        await finished
      }
    }

    describe("identity link of a contact", () => {
      test("records the identity once and is idempotent", async () => {
        const contactId = await insertContact()
        const leadgenId = nextLeadgenId()

        await db.transaction((tx) =>
          facebookLeadAdsLeadService.linkNewContact(
            { ...identityOf(leadgenId), contactId },
            tx,
          ),
        )
        await db.transaction((tx) =>
          facebookLeadAdsLeadService.linkNewContact(
            { ...identityOf(leadgenId), contactId },
            tx,
          ),
        )

        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId} AND "contactId" = ${contactId}::bigint`,
          ),
        ).toHaveLength(1)
      })

      test("an erased identity throws the typed error and writes nothing", async () => {
        const contactId = await insertContact()
        const leadgenId = nextLeadgenId()
        await tombstone(leadgenId)

        await expect(
          db.transaction((tx) =>
            facebookLeadAdsLeadService.linkNewContact(
              { ...identityOf(leadgenId), contactId },
              tx,
            ),
          ),
        ).rejects.toBeInstanceOf(AdsLeadErasedError)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId}`,
          ),
        ).toHaveLength(0)
      })

      test("an existing contact is linked to the lead in one transaction", async () => {
        const contactId = await insertContact()
        const leadgenId = nextLeadgenId()
        const leadId = await claimed(leadgenId)

        await expect(
          facebookLeadAdsLeadService.linkExistingContact({
            ...identityOf(leadgenId),
            contactId,
            leadId,
          }),
        ).resolves.toBe(true)

        const [lead] = await rows(
          sql`SELECT "contactId" FROM "FacebookLeadAdsLead" WHERE "id" = ${leadId}::bigint`,
        )
        expect(lead?.contactId).toBe(contactId)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId}`,
          ),
        ).toHaveLength(1)
      })

      test("a contact deleted while the link waits for its row lock leaves the lead unlinked and no identity", async () => {
        const contactId = await insertContact()
        const leadgenId = nextLeadgenId()
        const leadId = await claimed(leadgenId)

        // The deletion's barrier: the contact row lock, held until the delete commits.
        const commitDeletion = await holdTransaction(async (tx) => {
          await tx.execute(
            sql`SELECT 1 FROM "Contact" WHERE "id" = ${contactId}::bigint FOR UPDATE`,
          )
          await tx.execute(
            sql`DELETE FROM "Contact" WHERE "id" = ${contactId}::bigint`,
          )
        })
        const linking = facebookLeadAdsLeadService.linkExistingContact({
          ...identityOf(leadgenId),
          contactId,
          leadId,
        })
        await new Promise((resolve) => setTimeout(resolve, 200))
        await commitDeletion()

        await expect(linking).resolves.toBe(false)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId}`,
          ),
        ).toHaveLength(0)
        const [lead] = await rows(
          sql`SELECT "contactId" FROM "FacebookLeadAdsLead" WHERE "id" = ${leadId}::bigint`,
        )
        expect(lead?.contactId).toBeNull()
      })

      test("an erasure racing a link, in either order, neither deadlocks nor leaves an identity behind", async () => {
        for (let round = 0; round < 15; round++) {
          const contactId = await insertContact()
          const leadgenId = nextLeadgenId()
          const leadId = await claimed(leadgenId)
          // The erasure finds the person through an identity that already exists.
          await db.transaction((tx) =>
            adsLeadIdentityRepository.linkContact(
              { ...identityOf(leadgenId), contactId },
              tx,
            ),
          )

          const erase = db.transaction(async (tx) => {
            await tx.execute(
              sql`SELECT 1 FROM "Contact" WHERE "id" = ${contactId}::bigint FOR UPDATE`,
            )
            await adsLeadErasureRepository.eraseForContacts(
              { workspaceId, contactIds: [contactId] },
              tx,
            )
            await tx.execute(
              sql`DELETE FROM "Contact" WHERE "id" = ${contactId}::bigint`,
            )
          })
          const link = facebookLeadAdsLeadService
            .linkExistingContact({
              ...identityOf(leadgenId),
              contactId,
              leadId,
            })
            .catch((error: unknown) => {
              if (!(error instanceof AdsLeadErasedError)) {
                throw error
              }
              return false
            })

          await Promise.all([erase, link])

          expect(
            await rows(
              sql`SELECT 1 FROM "AdsLeadErasure" WHERE "leadgenId" = ${leadgenId}`,
            ),
          ).toHaveLength(1)
          expect(
            await rows(
              sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = ${leadgenId}`,
            ),
          ).toHaveLength(0)
          await expect(claim(leadgenId)).resolves.toEqual({ kind: "skipped" })
        }
      })
    })
  },
)
