// @vitest-environment node

/**
 * The lead engine's foundation on the production paths, against real PostgreSQL: deleting a
 * contact through `contactService.delete` tombstones and scrubs its leads (also after the
 * automation was deleted through the service), the readers behind `{{last_lead_id}}` with and
 * without a workspace on the row, the workspace purge draining the new tables, and the
 * backfill job's lease and kill switch. Skipped unless `DATABASE_URL` points at a reachable
 * database; run it with `pnpm --filter @chatbotx.io/business test:db`.
 */

import {
  contactModel,
  facebookLeadAdsAutomationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob: vi.fn(),
  integrationQueue: { getJob: vi.fn().mockResolvedValue(null) },
}))

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}
// A database of its own: these tests switch the guard trigger off and run the backfill, which
// moves the singleton rollout row and fills every row without a workspace.
const serverUrl = realDatabaseUrl()
const throwaway = serverUrl
  ? await createThrowawayDatabase(serverUrl, "business_foundation")
  : null
const databaseUrl = throwaway?.url ?? null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const claimRoute = {
  integrationType: "messenger",
  integrationIdentifier: "page",
  pageId: "page",
  formId: "f",
  scopeUnstamped: true,
}

let sequence = 0
const newId = (): string =>
  String(BigInt(Date.now()) * 1_000_000n + BigInt(++sequence))

describe.skipIf(!databaseUrl)(
  "ads lead foundation (production paths)",
  async () => {
    // After the environment points at the throwaway database: the client connects on import.
    const { db, sql } = await import("@chatbotx.io/database/client")
    const { contactService } = await import("../../src/contact/service")
    const { facebookLeadAdsAutomationService, facebookLeadAdsLeadService } =
      await import("../../src/facebook-lead-ads-automation/service")
    const { workspaceLifecycleService } = await import(
      "../../src/workspace-lifecycle/service"
    )
    const { runAdsLeadBackfill } = await import("../../src/ads-lead/backfill")

    let workspaceId: string
    let otherWorkspaceId: string
    let automationId: string

    const insertAutomation = async (
      workspace: string,
      formId = `form-${newId()}`,
    ) => {
      const [automation] = await db
        .insert(facebookLeadAdsAutomationModel)
        .values({
          name: `Leads ${newId()}`,
          workspaceId: workspace,
          pageId: "page",
          formId,
          formName: "Spring form",
          fieldMapping: [],
        })
        .returning({ id: facebookLeadAdsAutomationModel.id })
      return automation?.id ?? ""
    }

    const insertContact = async (workspace: string): Promise<string> => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId: workspace })
        .returning({ id: contactModel.id })
      return contact?.id ?? ""
    }

    const insertLead = async (input: {
      automationId?: string | null
      leadgenId: string
      contactId?: string | null
      workspaceId?: string | null
      matchedAutomationId?: string | null
      network?: string
      createdAt?: Date
      formName?: string
      formId?: string
      state?: string
      engineProtocol?: number
    }): Promise<string> => {
      const id = newId()
      await db.execute(sql`
      INSERT INTO "FacebookLeadAdsLead"
        ("id","automationId","leadgenId","contactId","workspaceId","matchedAutomationId","network","createdAt","formName","formId","state","engineProtocol")
      VALUES (${id}, ${input.automationId ?? null}, ${input.leadgenId}, ${input.contactId ?? null},
        ${input.workspaceId ?? null}, ${input.matchedAutomationId ?? null}, ${input.network ?? "meta"},
        ${input.createdAt ?? new Date()}, ${input.formName ?? null}, ${input.formId ?? null},
        ${input.state ?? "legacy"}, ${input.engineProtocol ?? null})
    `)
      return id
    }

    /** A row of the shape history has: no workspace of its own (the guard trigger would fill it). */
    const withoutGuard = async (run: () => Promise<void>) => {
      await db.execute(
        sql`ALTER TABLE "FacebookLeadAdsLead" DISABLE TRIGGER "FacebookLeadAdsLead_1_guard"`,
      )
      try {
        await run()
      } finally {
        await db.execute(
          sql`ALTER TABLE "FacebookLeadAdsLead" ENABLE TRIGGER "FacebookLeadAdsLead_1_guard"`,
        )
      }
    }

    const rows = async (text: ReturnType<typeof sql>) =>
      (await db.execute<Record<string, unknown>>(text)).rows

    beforeEach(async () => {
      const suffix = `${Date.now()}-${Math.random()}`
      const [user] = await db
        .insert(userModel)
        .values({ email: `ads-lead-db-${suffix}@example.test` })
        .returning({ id: userModel.id })
      const [workspace, other] = await db
        .insert(workspaceModel)
        .values([
          { name: `lead-a-${suffix}`, ownerId: user?.id as string },
          { name: `lead-b-${suffix}`, ownerId: user?.id as string },
        ])
        .returning({ id: workspaceModel.id })
      workspaceId = workspace?.id as string
      otherWorkspaceId = other?.id as string
      automationId = await insertAutomation(workspaceId)
      await db.execute(
        sql`UPDATE "AdsLeadRollout" SET "backfillDoneAt" = NULL, "backfillCursor" = NULL, "backfillToken" = NULL, "backfillLeaseUntil" = NULL WHERE "id" = 1`,
      )
    })

    afterEach(() => {
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    })

    afterAll(async () => {
      await db.$client.end()
    })

    describe("contact deletion", () => {
      const deleteContacts = async (ids: string[]) => {
        vi.spyOn(contactService, "invalidate").mockResolvedValue()
        return await contactService.delete({ workspaceId, ids })
      }

      test("tombstones and scrubs the leads of a deleted contact, and a redelivery is refused", async () => {
        const contactId = await insertContact(workspaceId)
        const leadId = await insertLead({
          automationId,
          leadgenId: "lead-erase",
          contactId,
        })
        await db.execute(
          sql`UPDATE "FacebookLeadAdsLead" SET "answers" = '{"email":"p@x.test"}' WHERE id = ${leadId}`,
        )

        await deleteContacts([contactId])

        expect(
          await rows(sql`SELECT 1 FROM "Contact" WHERE id = ${contactId}`),
        ).toHaveLength(0)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadErasure" WHERE "workspaceId" = ${workspaceId} AND "network" = 'meta' AND "leadgenId" = 'lead-erase'`,
          ),
        ).toHaveLength(1)
        const lead = (
          await rows(
            sql`SELECT answers, "erasedAt", "contactId" FROM "FacebookLeadAdsLead" WHERE id = ${leadId}`,
          )
        )[0]
        expect(lead).toMatchObject({ answers: null, contactId: null })
        expect(lead?.erasedAt).not.toBeNull()

        await expect(
          facebookLeadAdsLeadService.claim({
            automationId,
            workspaceId,
            leadgenId: "lead-erase",
            formId: "f",
            route: claimRoute,
          }),
        ).resolves.toEqual({ kind: "skipped" })
      })

      test("a lead whose automation was deleted through the service is still erased with its contact", async () => {
        const contactId = await insertContact(workspaceId)
        await insertLead({ automationId, leadgenId: "lead-orphan", contactId })

        await facebookLeadAdsAutomationService.deleteMany({
          workspaceId,
          ids: [automationId],
        })
        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" = 'lead-orphan'`,
          ),
        ).toHaveLength(0)

        await deleteContacts([contactId])

        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadErasure" WHERE "workspaceId" = ${workspaceId} AND "leadgenId" = 'lead-orphan'`,
          ),
        ).toHaveLength(1)
        // The person's lead cannot come back through a rebuilt automation.
        const rebuilt = await insertAutomation(workspaceId)
        await expect(
          facebookLeadAdsLeadService.claim({
            automationId: rebuilt,
            workspaceId,
            leadgenId: "lead-orphan",
            formId: "f",
            route: claimRoute,
          }),
        ).resolves.toEqual({ kind: "skipped" })
      })

      test("a history lead without a workspace is captured by the service's own delete and erased too", async () => {
        const contactId = await insertContact(workspaceId)
        await withoutGuard(async () => {
          await insertLead({
            automationId,
            leadgenId: "lead-null-workspace",
            contactId,
          })
        })

        await facebookLeadAdsAutomationService.deleteMany({
          workspaceId,
          ids: [automationId],
        })
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "workspaceId" = ${workspaceId} AND "leadgenId" = 'lead-null-workspace'`,
          ),
        ).toHaveLength(1)

        await deleteContacts([contactId])
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadErasure" WHERE "workspaceId" = ${workspaceId} AND "leadgenId" = 'lead-null-workspace'`,
          ),
        ).toHaveLength(1)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "contactId" = ${contactId}`,
          ),
        ).toHaveLength(0)
      })

      test("a duplicate linked to another contact is scrubbed when only the first contact is deleted", async () => {
        const first = await insertContact(workspaceId)
        const second = await insertContact(workspaceId)
        const secondAutomation = await insertAutomation(workspaceId)
        await insertLead({
          automationId,
          leadgenId: "lead-dup",
          contactId: first,
        })
        const duplicate = await insertLead({
          automationId: secondAutomation,
          leadgenId: "lead-dup",
          contactId: second,
        })
        await db.execute(
          sql`UPDATE "FacebookLeadAdsLead" SET "answers" = '{"k":1}' WHERE id = ${duplicate}`,
        )

        await deleteContacts([first])

        expect(
          (
            await rows(
              sql`SELECT answers FROM "FacebookLeadAdsLead" WHERE id = ${duplicate}`,
            )
          )[0]?.answers,
        ).toBeNull()
        expect(
          await rows(sql`SELECT 1 FROM "Contact" WHERE id = ${second}`),
        ).toHaveLength(1)
      })

      test("keeps the contact when the lead erasure fails, since both run in one transaction", async () => {
        const contactId = await insertContact(workspaceId)
        await insertLead({ automationId, leadgenId: "lead-atomic", contactId })
        const { adsLeadErasureRepository } = await import(
          "@chatbotx.io/database/repositories/ads-lead"
        )
        vi.spyOn(
          adsLeadErasureRepository,
          "eraseForContacts",
        ).mockRejectedValue(new Error("boom"))

        await expect(deleteContacts([contactId])).rejects.toThrow("boom")

        expect(
          await rows(sql`SELECT 1 FROM "Contact" WHERE id = ${contactId}`),
        ).toHaveLength(1)
      })
    })

    describe("findLatestByContact", () => {
      test("returns the newest Meta lead whether or not the row carries a workspace, and ignores other workspaces and networks", async () => {
        const contactId = await insertContact(workspaceId)
        await withoutGuard(async () => {
          await insertLead({
            automationId,
            leadgenId: "old-history",
            contactId,
            createdAt: new Date("2026-01-01"),
          })
        })
        expect(
          (
            await facebookLeadAdsLeadService.findLatestByContact({
              workspaceId,
              contactId,
            })
          )?.leadgenId,
        ).toBe("old-history")

        await insertLead({
          automationId,
          leadgenId: "with-workspace",
          contactId,
          createdAt: new Date("2026-02-01"),
        })
        expect(
          (
            await facebookLeadAdsLeadService.findLatestByContact({
              workspaceId,
              contactId,
            })
          )?.leadgenId,
        ).toBe("with-workspace")

        await insertLead({
          automationId: null,
          workspaceId,
          leadgenId: "google-lead",
          contactId,
          network: "google",
          createdAt: new Date("2026-03-01"),
          state: "ready",
          engineProtocol: 2,
        })
        expect(
          (
            await facebookLeadAdsLeadService.findLatestByContact({
              workspaceId,
              contactId,
            })
          )?.leadgenId,
        ).toBe("with-workspace")

        expect(
          await facebookLeadAdsLeadService.findLatestByContact({
            workspaceId: otherWorkspaceId,
            contactId,
          }),
        ).toBeUndefined()
      })

      test("keeps a lead whose automation is gone", async () => {
        const contactId = await insertContact(workspaceId)
        await insertLead({
          automationId: null,
          workspaceId,
          matchedAutomationId: automationId,
          leadgenId: "receipt-lead",
          contactId,
          state: "ready",
          engineProtocol: 2,
          createdAt: new Date("2026-04-01"),
        })
        await facebookLeadAdsAutomationService.deleteMany({
          workspaceId,
          ids: [automationId],
        })

        expect(
          (
            await facebookLeadAdsLeadService.findLatestByContact({
              workspaceId,
              contactId,
            })
          )?.leadgenId,
        ).toBe("receipt-lead")
      })
    })

    describe("workspace purge", () => {
      test("drains the leads, their children, the identity and tombstone tables, and leaves another workspace and the rollout alone", async () => {
        const contactId = await insertContact(workspaceId)
        const otherContact = await insertContact(otherWorkspaceId)
        const otherAutomation = await insertAutomation(otherWorkspaceId)
        const receipt = await insertLead({
          automationId: null,
          workspaceId,
          matchedAutomationId: automationId,
          leadgenId: "purge-receipt",
          contactId,
          state: "ready",
          engineProtocol: 2,
        })
        await withoutGuard(async () => {
          await insertLead({
            automationId,
            leadgenId: "purge-history",
            contactId,
          })
        })
        await insertLead({
          automationId,
          leadgenId: "purge-with-workspace",
          contactId,
        })
        await db.execute(
          sql`INSERT INTO "AdsLeadStatusChange" ("id","workspaceId","leadId","fromStatus","toStatus","version","via") VALUES (${newId()}, ${workspaceId}, ${receipt}, 'new', 'qualified', 1, 'api')`,
        )
        await db.execute(
          sql`INSERT INTO "AdsLeadEvent" ("id","workspaceId","leadId","kind","version","payload") VALUES (${newId()}, ${workspaceId}, ${receipt}, 'received', 0, '{}')`,
        )
        await db.execute(
          sql`INSERT INTO "AdsLeadMappingOp" ("id","workspaceId","leadId","fieldKey","appliedAt") VALUES (${newId()}, ${workspaceId}, ${receipt}, 'email', now())`,
        )
        await db.execute(
          sql`INSERT INTO "AdsLeadErasure" ("workspaceId","network","leadgenId") VALUES (${workspaceId}, 'meta', 'tombstone')`,
        )
        const otherLead = await insertLead({
          automationId: otherAutomation,
          leadgenId: "survivor",
          contactId: otherContact,
        })
        await db.execute(
          sql`INSERT INTO "AdsLeadErasure" ("workspaceId","network","leadgenId") VALUES (${otherWorkspaceId}, 'meta', 'survivor-tombstone')`,
        )

        await workspaceLifecycleService.purgeWorkspaceHeavyData({
          workspaceId,
          deadlineAt: Date.now() + 60_000,
        })

        for (const table of [
          "FacebookLeadAdsLead",
          "AdsLeadStatusChange",
          "AdsLeadEvent",
          "AdsLeadMappingOp",
          "AdsLeadIdentity",
          "AdsLeadErasure",
        ]) {
          const left = await rows(
            sql`SELECT count(*)::int AS n FROM ${sql.raw(`"${table}"`)} WHERE "workspaceId" = ${workspaceId}`,
          )
          expect(left[0]?.n, table).toBe(0)
        }
        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE id = ${otherLead}`,
          ),
        ).toHaveLength(1)
        expect(
          await rows(
            sql`SELECT 1 FROM "AdsLeadErasure" WHERE "workspaceId" = ${otherWorkspaceId}`,
          ),
        ).toHaveLength(1)
        expect(
          await rows(sql`SELECT 1 FROM "AdsLeadRollout" WHERE id = 1`),
        ).toHaveLength(1)
      })

      test("reaches a history lead that has no workspace yet through the workspace's automations, until the backfill is done", async () => {
        await withoutGuard(async () => {
          await insertLead({ automationId, leadgenId: "purge-null-1" })
          await insertLead({ automationId, leadgenId: "purge-null-2" })
        })

        await workspaceLifecycleService.purgeWorkspaceHeavyData({
          workspaceId,
          deadlineAt: Date.now() + 60_000,
        })

        expect(
          await rows(
            sql`SELECT 1 FROM "FacebookLeadAdsLead" WHERE "leadgenId" LIKE 'purge-null-%'`,
          ),
        ).toHaveLength(0)
      })
    })

    describe("purge order", () => {
      test("rows without a workspace are drained before the workspace pass, so a backfill batch in between loses no row to the final cascade", async () => {
        const { workspacePurgeRepository } = await import(
          "@chatbotx.io/database/repositories"
        )
        const calls: string[] = []
        const legacy = vi.spyOn(
          workspacePurgeRepository,
          "deleteLeadsWithoutWorkspaceBatch",
        )
        const heavy = vi.spyOn(
          workspacePurgeRepository,
          "deleteWorkspaceRowsBatch",
        )
        legacy.mockImplementation(() => {
          calls.push("withoutWorkspace")
          return Promise.resolve(0)
        })
        heavy.mockImplementation((table) => {
          calls.push(table)
          return Promise.resolve(0)
        })

        await workspaceLifecycleService.purgeWorkspaceHeavyData({
          workspaceId,
          deadlineAt: Date.now() + 60_000,
        })

        expect(calls.indexOf("withoutWorkspace")).toBeGreaterThanOrEqual(0)
        expect(calls.indexOf("withoutWorkspace")).toBeLessThan(
          calls.indexOf("FacebookLeadAdsLead"),
        )
      })
    })

    describe("backfill job", () => {
      const history = async (count: number) => {
        await withoutGuard(async () => {
          for (let index = 0; index < count; index += 1) {
            await insertLead({ automationId, leadgenId: `job-${newId()}` })
          }
        })
      }
      const missing = async () =>
        (
          await rows(
            sql`SELECT count(*)::int AS n FROM "FacebookLeadAdsLead" WHERE "workspaceId" IS NULL AND "automationId" = ${automationId}`,
          )
        )[0]?.n

      test("runs to completion, then later runs are one cheap check", async () => {
        await history(7)

        const result = await runAdsLeadBackfill({
          maxMilliseconds: 30_000,
          pause: async () => undefined,
        })

        expect(result).toMatchObject({ done: true, skipped: false })
        expect(await missing()).toBe(0)
        expect(
          await rows(
            sql`SELECT "backfillDoneAt" IS NOT NULL AS done FROM "AdsLeadRollout" WHERE id = 1`,
          ),
        ).toEqual([{ done: true }])
        expect(
          await runAdsLeadBackfill({ maxMilliseconds: 30_000 }),
        ).toMatchObject({ done: true, filled: 0, batches: 0 })
      })

      test("does nothing while another runner holds the lease", async () => {
        await history(2)
        await db.execute(
          sql`UPDATE "AdsLeadRollout" SET "backfillToken" = 'someone-else', "backfillLeaseUntil" = now() + interval '5 minutes' WHERE id = 1`,
        )

        const result = await runAdsLeadBackfill({
          maxMilliseconds: 5000,
          pause: async () => undefined,
        })

        expect(result).toMatchObject({ skipped: true, filled: 0 })
        expect(await missing()).toBe(2)
      })

      test("does nothing when the emergency switch is off", async () => {
        await history(2)
        vi.stubEnv("ADS_LEADS_BACKFILL_ENABLED", "false")

        const result = await runAdsLeadBackfill({
          maxMilliseconds: 5000,
          pause: async () => undefined,
        })

        expect(result).toMatchObject({ skipped: true, filled: 0, batches: 0 })
        expect(await missing()).toBe(2)
      })

      test("a budget that runs out leaves the cursor for the next run", async () => {
        await history(4)
        let clock = 0
        const result = await runAdsLeadBackfill({
          maxMilliseconds: 1,
          now: () => (clock += 5),
          pause: async () => undefined,
        })
        expect(result).toMatchObject({ done: false, batches: 0 })
        expect(await missing()).toBe(4)

        const next = await runAdsLeadBackfill({
          maxMilliseconds: 30_000,
          pause: async () => undefined,
        })
        expect(next.done).toBe(true)
        expect(await missing()).toBe(0)
      })
    })
  },
)
