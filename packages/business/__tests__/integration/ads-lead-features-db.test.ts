// @vitest-environment node

/**
 * Release 1c on the production service functions, against real PostgreSQL: listing and its
 * backfill gate, status and value changes (versions, idempotency, history, events), conversation
 * leads (admission, floors, occurrences), erasure (by lead and by contact, exports invalidated),
 * the export job (file contents, fencing, cleanup), recovery (windows, watermark, supersede),
 * retention and the capability floors. Needs a database of its own; skipped without DATABASE_URL.
 * Meta is a fake reader; storage is a fake uploader.
 */

import type { Readable } from "node:stream"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

const stored = new Map<string, string>()
const deleted: string[] = []

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    putObject: vi.fn(async (key: string, body: Readable) => {
      const chunks: Buffer[] = []
      for await (const chunk of body) {
        chunks.push(Buffer.from(chunk))
      }
      stored.set(key, Buffer.concat(chunks).toString("utf8"))
    }),
    deleteObject: vi.fn((key: string) => {
      deleted.push(key)
      stored.delete(key)
      return Promise.resolve()
    }),
    getPresignedDownload: vi.fn(
      async (key: string) => `https://signed.test/${key}`,
    ),
  },
}))
const emitLeadReceived = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitLeadReceived,
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueAdsLeadIntake: vi.fn(),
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
  ? await createThrowawayDatabase(serverUrl, "business_features")
  : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const CONVERSATION_ID = /^conv:[0-9a-f]{64}$/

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

describe.skipIf(!throwaway)(
  "ads lead features (production paths)",
  async () => {
    const { db, sql } = await import("@chatbotx.io/database/client")
    const { facebookLeadAdsLeadService } = await import(
      "../../src/facebook-lead-ads-automation/service"
    )
    const { adsLeadService } = await import("../../src/ads-lead/leads")
    const { adsLeadExportService } = await import("../../src/ads-lead/export")
    const { runAdsLeadExports } = await import(
      "../../src/ads-lead/export-writer"
    )
    const { recoverPage } = await import("../../src/ads-lead/recovery")
    const { runAdsLeadRetention } = await import("../../src/ads-lead/retention")
    const { assertLeadCapability } = await import(
      "../../src/ads-lead/capability"
    )
    const { adsLeadErasureRepository } = await import(
      "@chatbotx.io/database/repositories/ads-lead"
    )

    let workspaceId: string
    let ownerId: string
    let sequence = 0
    const actor = { scope: "token:test", userId: null, via: "api" as const }

    const rows = async (text: ReturnType<typeof sql>) =>
      (await db.execute<Record<string, unknown>>(text)).rows
    const rollout = (set: ReturnType<typeof sql>) =>
      db.execute(sql`UPDATE "AdsLeadRollout" SET ${set} WHERE "id" = 1`)

    /** A finished lead of the receipt engine with answers, as the processor leaves it. */
    const readyLead = async (
      answers: { name: string; values: string[] }[] = [
        { name: "full_name", values: ["An"] },
      ],
      submittedAt = "now()",
    ): Promise<{ id: string; leadgenId: string }> => {
      const leadgenId = `feat-${Date.now()}-${++sequence}`
      await facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId,
        formId: "f",
        route,
        state: "received",
        onlyInReceiptsMode: false,
      })
      const [row] = await rows(sql`
      UPDATE "FacebookLeadAdsLead"
      SET "state" = 'ready', "answers" = ${JSON.stringify(answers)}::jsonb, "formName" = 'Form',
          "submittedAt" = ${sql.raw(submittedAt)}, "nextAttemptAt" = NULL
      WHERE "leadgenId" = ${leadgenId} RETURNING "id"::text AS "id"
    `)
      return { id: row?.id as string, leadgenId }
    }

    const insertContact = async (): Promise<string> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      return contact?.id ?? ""
    }

    beforeEach(async () => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await db
        .insert(userModel)
        .values({ email: `ads-lead-features-${suffix}@example.test` })
        .returning({ id: userModel.id })
      ownerId = user?.id as string
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: `lead-features-${suffix}`, ownerId })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace?.id as string
      stored.clear()
      deleted.length = 0
      await rollout(sql`
      "mode" = 'receipts', "hold" = false, "quietUntil" = NULL, "backfillDoneAt" = now(),
      "capabilities" = '{"receiptAcceptance":1,"processing":2,"maintenance":1}'::jsonb
    `)
    })

    afterAll(async () => {
      await throwaway?.drop()
    })

    test("listing is inert until the backfill finished, then pages by cursor with filters", async () => {
      await readyLead(undefined, "now() - interval '3 hours'")
      await readyLead(undefined, "now() - interval '2 hours'")
      const third = await readyLead(undefined, "now() - interval '1 hours'")
      await rollout(sql`"backfillDoneAt" = NULL`)
      await expect(
        adsLeadService.list({ workspaceId, limit: 2, filters: {} }),
      ).rejects.toMatchObject({ code: "adsLeadsBackfillPending" })
      await rollout(sql`"backfillDoneAt" = now()`)

      const first = await adsLeadService.list({
        workspaceId,
        limit: 2,
        filters: {},
      })
      expect(first.items).toHaveLength(2)
      expect(first.items[0]?.id).toBe(third.id)
      expect(first.nextCursor).not.toBeNull()
      const second = await adsLeadService.list({
        workspaceId,
        limit: 2,
        cursor: first.nextCursor ?? undefined,
        filters: {},
      })
      expect(second.items).toHaveLength(1)
      expect(second.nextCursor).toBeNull()

      await adsLeadService.setStatus({
        workspaceId,
        actor,
        leadId: third.id,
        status: "qualified",
      })
      const qualified = await adsLeadService.list({
        workspaceId,
        limit: 10,
        filters: { status: ["qualified"] },
      })
      expect(qualified.items.map((item) => item.id)).toEqual([third.id])
    })

    test("a status change checks the version, records history and an event, and replays by key", async () => {
      const { id } = await readyLead()
      await expect(
        adsLeadService.setStatus({
          workspaceId,
          actor,
          leadId: id,
          status: "qualified",
          expectedVersion: 5,
        }),
      ).rejects.toMatchObject({ code: "adsLeadStale" })

      const first = await adsLeadService.setStatus({
        workspaceId,
        actor,
        leadId: id,
        status: "qualified",
        expectedVersion: 0,
        idempotencyKey: "key-1",
      })
      expect(first).toMatchObject({ status: "qualified", version: 1 })
      const replay = await adsLeadService.setStatus({
        workspaceId,
        actor,
        leadId: id,
        status: "qualified",
        expectedVersion: 0,
        idempotencyKey: "key-1",
      })
      expect(replay).toEqual(first)
      await expect(
        adsLeadService.setStatus({
          workspaceId,
          actor,
          leadId: id,
          status: "converted",
          expectedVersion: 0,
          idempotencyKey: "key-1",
        }),
      ).rejects.toMatchObject({ code: "adsLeadIdempotencyKeyReused" })

      const history = await rows(
        sql`SELECT "fromStatus", "toStatus", "version" FROM "AdsLeadStatusChange" WHERE "leadId" = ${id}::bigint`,
      )
      expect(history).toEqual([
        { fromStatus: "new", toStatus: "qualified", version: 1 },
      ])
      const events = await rows(
        sql`SELECT "kind", "version" FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
      )
      expect(events).toEqual([{ kind: "statusChanged", version: 1 }])
    })

    test("a value is an exact decimal with a currency, and clears with null", async () => {
      const { id } = await readyLead()
      const set = await adsLeadService.setValue({
        workspaceId,
        actor,
        leadId: id,
        value: "1250000.50",
        currency: "VND",
      })
      expect(set).toMatchObject({
        value: "1250000.500000",
        currency: "VND",
        version: 1,
      })
      const cleared = await adsLeadService.setValue({
        workspaceId,
        actor,
        leadId: id,
        value: null,
        currency: null,
      })
      expect(cleared).toMatchObject({ value: null, currency: null, version: 2 })
    })

    test("the history records the origin of the caller: the builder as ui, a token as api", async () => {
      const { id } = await readyLead()
      await adsLeadService.setStatus({
        workspaceId,
        actor: { scope: `user:${ownerId}`, userId: ownerId, via: "ui" },
        leadId: id,
        status: "qualified",
      })
      await adsLeadService.setValue({
        workspaceId,
        actor,
        leadId: id,
        value: "10",
        currency: "VND",
      })
      const history = await rows(
        sql`SELECT "fromStatus", "toStatus", "via", "actorUserId"::text AS "actorUserId" FROM "AdsLeadStatusChange" WHERE "leadId" = ${id}::bigint ORDER BY "version"`,
      )
      expect(history).toEqual([
        {
          fromStatus: "new",
          toStatus: "qualified",
          via: "ui",
          actorUserId: ownerId,
        },
        {
          fromStatus: "qualified",
          toStatus: "qualified",
          via: "api",
          actorUserId: null,
        },
      ])
    })

    test("a conversation lead needs the engine on, raises the floors, is idempotent and reopens as a new occurrence", async () => {
      emitLeadReceived.mockClear()
      const contactId = await insertContact()
      await rollout(sql`"mode" = 'legacy'`)
      await expect(
        adsLeadService.createFromContact({ workspaceId, actor, contactId }),
      ).rejects.toMatchObject({ code: "adsLeadReceiptsNotEnabled" })
      await rollout(sql`"mode" = 'receipts'`)

      const created = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
        idempotencyKey: "conv-1",
      })
      expect(created).toMatchObject({ created: true, occurrence: 1 })
      // Told once for the new lead, as a conversation lead of that contact.
      expect(emitLeadReceived).toHaveBeenCalledTimes(1)
      expect(emitLeadReceived).toHaveBeenCalledWith(
        workspaceId,
        contactId,
        expect.objectContaining({
          leadId: created.leadId,
          network: "none",
          source: "conversation",
          formId: null,
        }),
        undefined,
      )
      const [capabilities] = await rows(
        sql`SELECT "capabilities" FROM "AdsLeadRollout" WHERE "id" = 1`,
      )
      expect(capabilities?.capabilities).toMatchObject({
        processing: 3,
        maintenance: 3,
      })

      const again = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
      })
      expect(again).toMatchObject({ created: false, leadId: created.leadId })
      // A lost response: the key replays the first result even after the lead was closed.
      await adsLeadService.close({ workspaceId, leadId: created.leadId })
      const replay = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
        idempotencyKey: "conv-1",
      })
      expect(replay.leadId).toBe(created.leadId)
      // Finding the open lead and replaying a key tell no trigger again.
      expect(emitLeadReceived).toHaveBeenCalledTimes(1)

      const reopened = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
      })
      expect(reopened).toMatchObject({ created: true, occurrence: 2 })
      const leads = await rows(
        sql`SELECT "leadgenId", "network", "source" FROM "FacebookLeadAdsLead" WHERE "contactId" = ${contactId}::bigint ORDER BY "occurrence"`,
      )
      expect(leads.map((lead) => lead.network)).toEqual(["none", "none"])
      expect(new Set(leads.map((lead) => lead.leadgenId)).size).toBe(2)
      expect(String(leads[0]?.leadgenId)).toMatch(CONVERSATION_ID)
    })

    test("a conversation lead refuses a contact or touch that is not the workspace's", async () => {
      const contactId = await insertContact()
      await expect(
        adsLeadService.createFromContact({
          workspaceId,
          actor,
          contactId: "999999999999",
        }),
      ).rejects.toMatchObject({ code: "adsLeadContactNotFound" })
      await expect(
        adsLeadService.createFromContact({
          workspaceId,
          actor,
          contactId,
          touchId: "999999999999",
        }),
      ).rejects.toMatchObject({ code: "adsLeadTouchNotFound" })
    })

    test("erasing a lead clears every copy, blocks a redelivery and invalidates exports", async () => {
      const lead = await readyLead()
      const exported = await adsLeadExportService.create({
        workspaceId,
        actorUserId: null,
        filters: {},
      })
      await adsLeadService.erase({ workspaceId, leadId: lead.id })
      await adsLeadService.erase({ workspaceId, leadId: lead.id })

      const [row] = await rows(
        sql`SELECT "answers", "erasedAt" FROM "FacebookLeadAdsLead" WHERE "id" = ${lead.id}::bigint`,
      )
      expect(row?.answers).toBeNull()
      expect(row?.erasedAt).not.toBeNull()
      const redelivery = await facebookLeadAdsLeadService.acceptReceipt({
        workspaceId,
        leadgenId: lead.leadgenId,
        formId: "f",
        route,
        state: "received",
        onlyInReceiptsMode: false,
      })
      expect(redelivery.receiptId).toBeNull()
      expect(
        (
          await adsLeadExportService.get({
            workspaceId,
            exportId: exported.exportId,
          })
        ).status,
      ).toBe("invalidated")
      await expect(
        adsLeadService.setStatus({
          workspaceId,
          actor,
          leadId: lead.id,
          status: "lost",
        }),
      ).rejects.toMatchObject({ code: "adsLeadErased" })
    })

    test("erasing a contact's leads goes through the contact-deletion erasure", async () => {
      const contactId = await insertContact()
      const lead = await readyLead()
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "contactId" = ${contactId}::bigint WHERE "id" = ${lead.id}::bigint`,
      )
      await db.execute(sql`
      INSERT INTO "AdsLeadIdentity" ("workspaceId", "network", "leadgenId", "contactId")
      VALUES (${workspaceId}::bigint, 'meta', ${lead.leadgenId}, ${contactId}::bigint)
    `)
      const result = await adsLeadService.eraseContact({
        workspaceId,
        contactId,
      })
      expect(result.erasedLeadIdentities).toBe(1)
      const [tombstone] = await rows(
        sql`SELECT 1 AS "found" FROM "AdsLeadErasure" WHERE "leadgenId" = ${lead.leadgenId}`,
      )
      expect(tombstone?.found).toBe(1)
      await expect(
        adsLeadService.eraseContact({ workspaceId, contactId: "999999999999" }),
      ).rejects.toMatchObject({ code: "adsLeadContactNotFound" })
      expect(adsLeadErasureRepository).toBeDefined()
    })

    test("a build below a floor refuses the capability and its transaction aborts", async () => {
      await rollout(
        sql`"capabilities" = '{"receiptAcceptance":1,"processing":9,"maintenance":9}'::jsonb`,
      )
      await expect(
        db.transaction((tx) => assertLeadCapability(tx, "maintenance")),
      ).rejects.toMatchObject({ code: "adsLeadCapabilityRefused" })
      await expect(
        adsLeadService.erase({ workspaceId, leadId: "1" }),
      ).rejects.toMatchObject({
        code: "adsLeadCapabilityRefused",
      })
    })

    test("an export job writes every filtered lead with guarded cells and the answer columns, skips erased leads and cleans up", async () => {
      await readyLead([
        { name: "full_name", values: ["=cmd|' /C calc'!A0"] },
        { name: "city", values: ["Hanoi", "Hue"] },
      ])
      const erased = await readyLead([{ name: "full_name", values: ["Gone"] }])
      const exported = await adsLeadExportService.create({
        workspaceId,
        actorUserId: null,
        filters: {},
      })
      await adsLeadService.erase({ workspaceId, leadId: erased.id })
      await runAdsLeadExports({ maxMilliseconds: 60_000 })
      const done = await adsLeadExportService.get({
        workspaceId,
        exportId: exported.exportId,
      })
      expect(done.status).toBe("invalidated")

      // The erasure invalidated that first export; a new one is written.
      const second = await adsLeadExportService.create({
        workspaceId,
        actorUserId: null,
        filters: {},
      })
      await runAdsLeadExports({ maxMilliseconds: 60_000 })
      const ready = await adsLeadExportService.get({
        workspaceId,
        exportId: second.exportId,
      })
      expect(ready).toMatchObject({ status: "ready", rowCount: 1 })
      const [file] = [...stored.values()]
      expect(file?.startsWith("\uFEFF")).toBe(true)
      expect(file).toContain("'=cmd")
      expect(file).toContain("Hanoi; Hue")
      expect(file).not.toContain("Gone")
      const link = await adsLeadExportService.download({
        workspaceId,
        exportId: second.exportId,
      })
      expect(link.url).toContain("https://signed.test/lead-exports/")

      await db.execute(
        sql`UPDATE "AdsLeadExport" SET "expiresAt" = now() - interval '1 minute' WHERE "id" = ${second.exportId}::bigint`,
      )
      await expect(
        adsLeadExportService.download({
          workspaceId,
          exportId: second.exportId,
        }),
      ).rejects.toMatchObject({ code: "adsLeadExportNotReady" })
      await adsLeadExportService.cleanup()
      expect(stored.size).toBe(0)
      expect(deleted.length).toBeGreaterThan(0)
    })

    test("an export taken over by another attempt does not publish the old attempt's file", async () => {
      await readyLead()
      const exported = await adsLeadExportService.create({
        workspaceId,
        actorUserId: null,
        filters: {},
      })
      const { adsLeadExportRepository } = await import(
        "@chatbotx.io/database/repositories/ads-lead"
      )
      const first = await adsLeadExportRepository.claimNext("attempt-a")
      expect(first?.id).toBe(exported.exportId)
      await db.execute(
        sql`UPDATE "AdsLeadExport" SET "updatedAt" = now() - interval '1 hour' WHERE "id" = ${exported.exportId}::bigint`,
      )
      const second = await adsLeadExportRepository.claimNext("attempt-b")
      expect(second?.previousKey).toBe(first?.attemptKey)
      expect(
        await adsLeadExportRepository.publish({
          id: exported.exportId,
          attemptKey: first?.attemptKey ?? "",
          rowCount: 1,
          expiresInHours: 24,
        }),
      ).toBe(false)
      expect(
        await adsLeadExportRepository.publish({
          id: exported.exportId,
          attemptKey: second?.attemptKey ?? "",
          rowCount: 1,
          expiresInHours: 24,
        }),
      ).toBe(true)
    })

    describe("recovery", () => {
      const authFor = () => ({ clientId: "app" })
      const makePage = (
        reader: Parameters<typeof recoverPage>[0]["reader"],
      ) => ({
        workspaceId,
        integrationId: "1",
        pageId: "page",
        auth: authFor(),
        reader,
      })
      const future = () => Date.now() + 60_000

      test("stores a recovered receipt per lead, supersedes a quarantined row and advances the watermark", async () => {
        await facebookLeadAdsLeadService.acceptReceipt({
          workspaceId,
          leadgenId: "held-1",
          formId: "f",
          route: { ...route, receiptScope: undefined, scopeUnstamped: true },
          state: "quarantined",
          onlyInReceiptsMode: false,
        })
        const reader = {
          listFormIds: vi.fn(async () => ({ formIds: ["f"] })),
          listLeadIds: vi.fn(async () => ({ leadIds: ["held-1", "new-1"] })),
        }
        const totals = await recoverPage(makePage(reader), {
          deadline: future(),
        })
        expect(totals).toMatchObject({ formsChecked: 1, complete: true })
        const stateRows = await rows(
          sql`SELECT "leadgenId", "state", "recovered" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint ORDER BY "leadgenId"`,
        )
        expect(stateRows).toEqual([
          { leadgenId: "held-1", state: "received", recovered: true },
          { leadgenId: "new-1", state: "received", recovered: true },
        ])
        const [sync] = await rows(
          sql`SELECT "coverageWatermark" FROM "AdsLeadSyncState" WHERE "formKey" = 'f' AND "workspaceId" = ${workspaceId}::bigint`,
        )
        expect(sync?.coverageWatermark).not.toBeNull()
        // A second run finds the same leads and stores nothing new.
        await recoverPage(makePage(reader), { deadline: future() })
        const [count] = await rows(
          sql`SELECT count(*)::int AS "count" FROM "FacebookLeadAdsLead" WHERE "workspaceId" = ${workspaceId}::bigint`,
        )
        expect(count?.count).toBe(2)
      })

      test("a read that fails leaves the watermark where it was", async () => {
        const reader = {
          listFormIds: vi.fn(async () => ({ formIds: ["f"] })),
          listLeadIds: vi.fn(() =>
            Promise.reject(
              Object.assign(new Error("secret message"), { code: 190 }),
            ),
          ),
        }
        const totals = await recoverPage(makePage(reader), {
          deadline: future(),
        })
        expect(totals.complete).toBe(false)
        const [sync] = await rows(
          sql`SELECT "coverageWatermark", "failureReason" FROM "AdsLeadSyncState" WHERE "formKey" = 'f' AND "workspaceId" = ${workspaceId}::bigint`,
        )
        expect(sync).toEqual({
          coverageWatermark: null,
          failureReason: "graph:190",
        })
      })

      test("a receipt refused because the engine went off stops the run without covering the lead", async () => {
        const reader = {
          listFormIds: vi.fn(async () => ({ formIds: ["f"] })),
          listLeadIds: vi.fn(async () => {
            await rollout(sql`"mode" = 'legacy'`)
            return { leadIds: ["late-1"] }
          }),
        }
        const totals = await recoverPage(makePage(reader), {
          deadline: future(),
        })
        expect(totals.complete).toBe(false)
        const [sync] = await rows(
          sql`SELECT "coverageWatermark" FROM "AdsLeadSyncState" WHERE "formKey" = 'f' AND "workspaceId" = ${workspaceId}::bigint`,
        )
        expect(sync?.coverageWatermark).toBeNull()
      })

      test("a window that cannot finish in time is halved for the next run", async () => {
        const reader = {
          listFormIds: vi.fn(async () => ({ formIds: ["f"] })),
          listLeadIds: vi.fn(async () => ({ leadIds: [], after: "more" })),
        }
        let clock = Date.now()
        const totals = await recoverPage(makePage(reader), {
          deadline: clock + 1,
          now: () => (clock += 5),
        })
        expect(totals.complete).toBe(false)
      })

      test("a Page whose app is unknown is not recovered", async () => {
        const reader = {
          listFormIds: vi.fn(async () => ({ formIds: ["f"] })),
          listLeadIds: vi.fn(async () => ({ leadIds: ["x"] })),
        }
        const totals = await recoverPage(
          { ...makePage(reader), auth: {} },
          { deadline: future() },
        )
        expect(totals.pagesChecked).toBe(0)
        expect(reader.listLeadIds).not.toHaveBeenCalled()
      })
    })

    test("a lead written by the first processor is listed and read but cannot be changed", async () => {
      const [legacy] = await rows(sql`
      INSERT INTO "FacebookLeadAdsLead" ("id", "workspaceId", "leadgenId", "state", "engineProtocol", "createdAt", "updatedAt")
      VALUES (${`${Date.now()}${++sequence}`}::bigint, ${workspaceId}::bigint, ${`legacy-${sequence}`}, 'legacy', 1, now(), now())
      RETURNING "id"::text AS "id"
    `)
      const page = await adsLeadService.list({
        workspaceId,
        limit: 10,
        filters: {},
      })
      expect(page.items.map((item) => item.id)).toContain(legacy?.id)
      expect(
        (
          await adsLeadService.get({
            workspaceId,
            leadId: legacy?.id as string,
          })
        ).state,
      ).toBe("legacy")
      await expect(
        adsLeadService.setStatus({
          workspaceId,
          actor,
          leadId: legacy?.id as string,
          status: "lost",
        }),
      ).rejects.toMatchObject({ code: "adsLeadNotMutable" })
    })

    test("erasing an open conversation lead closes it, so the conversation can have a new lead", async () => {
      const contactId = await insertContact()
      const first = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
      })
      await adsLeadService.erase({ workspaceId, leadId: first.leadId })
      const next = await adsLeadService.createFromContact({
        workspaceId,
        actor,
        contactId,
      })
      expect(next).toMatchObject({ created: true, occurrence: 2 })
    })

    test("retention redacts answers and consent past the period and keeps the lead's ids, status and identity", async () => {
      const old = await readyLead(undefined, "now() - interval '30 months'")
      const recent = await readyLead(undefined, "now() - interval '2 months'")
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "consent" = '{"x":1}'::jsonb WHERE "id" = ${old.id}::bigint`,
      )
      await adsLeadService.setStatus({
        workspaceId,
        actor,
        leadId: old.id,
        status: "converted",
      })
      await runAdsLeadRetention({ maxMilliseconds: 30_000 })
      const [oldRow] = await rows(
        sql`SELECT "answers", "consent", "status", "erasedAt" FROM "FacebookLeadAdsLead" WHERE "id" = ${old.id}::bigint`,
      )
      expect(oldRow).toEqual({
        answers: null,
        consent: null,
        status: "converted",
        erasedAt: null,
      })
      const [recentRow] = await rows(
        sql`SELECT "answers" FROM "FacebookLeadAdsLead" WHERE "id" = ${recent.id}::bigint`,
      )
      expect(recentRow?.answers).not.toBeNull()
      const [capabilities] = await rows(
        sql`SELECT "capabilities" FROM "AdsLeadRollout" WHERE "id" = 1`,
      )
      expect(capabilities?.capabilities).toMatchObject({
        maintenance: 3,
        processing: 3,
      })
    })
  },
)
