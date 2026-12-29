import { createHmac } from "node:crypto"
import { facebookLeadAdsLeadService } from "@chatbotx.io/business"
import { acceptLeadgenAtIngress } from "@chatbotx.io/business/ads-lead/ingress"
import { ADS_LEAD_PROTOCOL } from "@chatbotx.io/business/ads-lead/protocol"
import { buildLeadReceiptScope } from "@chatbotx.io/business/ads-lead/receipt-scope"
import { db, sql } from "@chatbotx.io/database/client"
import { facebookLeadAdsAutomationModel } from "@chatbotx.io/database/schema"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { createId } from "@chatbotx.io/utils"
import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import { adsLeadIntakeQueue } from "@chatbotx.io/worker-config"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  numericId,
  seedContact,
  seedMessengerChannel,
  seedWorkspace,
  uniq,
} from "./support/seed"

// Only the outbound Graph calls are stubbed; the receipt, the claim, the contact path, the
// mapping and every write run for real on the throwaway database.
const graph = vi.hoisted(() => ({
  getLead: vi.fn(),
  getLeadgenFormName: vi.fn(),
  getLeadAdAttribution: vi.fn(),
}))
vi.mock("@chatbotx.io/integration-messenger/apis/leadgen", () => ({
  getLead: graph.getLead,
  getLeadgenFormName: graph.getLeadgenFormName,
  getLeadAdAttribution: graph.getLeadAdAttribution,
}))

// The form's own test-lead list (a lead with no ad is checked against it).
const forms = vi.hoisted(() => ({ listTestLeads: vi.fn() }))
vi.mock(
  "@chatbotx.io/integration-messenger/apis/leadgen-forms",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/integration-messenger/apis/leadgen-forms")
    >()),
    listTestLeads: forms.listTestLeads,
  }),
)

const eventMocks = vi.hoisted(() => ({ emitLeadReceived: vi.fn() }))
vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitLeadReceived: eventMocks.emitLeadReceived,
}))

const leadResponse = (psid: string | null, email = "ada@example.test") => ({
  id: "lead",
  created_time: "2026-10-23T08:00:00+0000",
  field_data: [
    ...(psid
      ? [
          {
            name: "inbox_url",
            values: [`https://business.facebook.com/latest/${psid}?nav=1`],
          },
        ]
      : []),
    { name: "full_name", values: ["Ada Lead"] },
    { name: "email", values: [email] },
  ],
})

type World = Awaited<ReturnType<typeof buildWorld>>

const buildWorld = async () => {
  const { workspace, owner } = await seedWorkspace()
  const pageId = numericId()
  const channel = await seedMessengerChannel(workspace.id, pageId)
  const integration = await db.query.integrationMessengerModel.findFirst({
    where: { pageId },
  })
  const psid = numericId()
  const contact = await seedContact({
    workspaceId: workspace.id,
    inboxId: channel.inboxId,
    channel: "messenger",
    sourceId: psid,
    firstName: "Ada",
  })
  return {
    workspaceId: workspace.id,
    ownerUserId: owner.id,
    integrationId: integration?.id ?? "",
    inboxId: channel.inboxId,
    pageId,
    psid,
    contact,
  }
}

const stamped = (
  world: World,
  leadgenId: string,
  appId = "e2e-app",
): IntegrationJobProcessLeadgen["data"] => ({
  integrationType: "messenger",
  integrationIdentifier: world.pageId,
  leadgenId,
  formId: "8001",
  receiptScope: buildLeadReceiptScope(
    { workspaceId: world.workspaceId, integrationId: world.integrationId },
    { ownerUserId: null, appId },
    "platform",
  ),
})

const seedAutomation = async (
  world: World,
  fieldMapping: { key: string; label: string; type: string; target: string }[],
) => {
  const id = createId()
  await db.insert(facebookLeadAdsAutomationModel).values({
    id,
    name: uniq("automation"),
    workspaceId: world.workspaceId,
    pageId: world.pageId,
    pageName: "Page",
    formId: "8001",
    formName: "Form",
    fieldMapping,
  })
  return id
}

const setMode = (mode: "legacy" | "receipts") =>
  db.execute(
    sql`UPDATE "AdsLeadRollout" SET "mode" = ${mode}, "quietUntil" = NULL WHERE "id" = 1`,
  )

const leadOf = async (leadgenId: string) =>
  (
    await db.query.facebookLeadAdsLeadModel.findMany({
      where: { leadgenId },
    })
  )[0]

const counterOf = async (id: string) =>
  (await db.query.facebookLeadAdsAutomationModel.findFirst({ where: { id } }))
    ?.leadsHandledCount

const rowsOf = async (text: ReturnType<typeof sql>) =>
  (await db.execute<Record<string, unknown>>(text)).rows

describe.skipIf(!hasThrowawayDatabase())(
  "Lead receipts: accepted, leased, processed, retried, arbitrated",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      // Receipts the other suites of this database left behind are not this suite's to process.
      await db.execute(
        sql`DELETE FROM "FacebookLeadAdsLead" WHERE "state" IN ('received', 'processing', 'partial', 'failed')`,
      )
    })
    afterAll(async () => {
      await setMode("legacy")
      await closeDatabase()
    })
    beforeEach(async () => {
      graph.getLead.mockReset()
      graph.getLeadgenFormName.mockReset()
      graph.getLeadAdAttribution.mockReset()
      graph.getLeadAdAttribution.mockRejectedValue(new Error("graph #100"))
      forms.listTestLeads.mockReset()
      forms.listTestLeads.mockResolvedValue([])
      eventMocks.emitLeadReceived.mockReset()
      eventMocks.emitLeadReceived.mockResolvedValue(undefined)
      await setMode("receipts")
    })

    const accept = async (
      world: World,
      leadgenId: string,
      extra: { adgroupId?: string } = {},
    ) => {
      const { acceptLeadgenReceipt } = await import(
        "../../src/integration/handlers/lead-ads/receipt"
      )
      await acceptLeadgenReceipt({ ...stamped(world, leadgenId), ...extra })
      const [row] = await rowsOf(
        sql`SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadgenId} AND "state" <> 'legacy'`,
      )
      if (!row) {
        throw new Error("no receipt stored")
      }
      return row.id as string
    }

    const process = async (id: string) => {
      const { processReceipt } = await import(
        "../../src/integration/handlers/lead-ads/receipt-processor"
      )
      await processReceipt(id)
    }

    const makeDue = (id: string) =>
      db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = ${id}::bigint`,
      )

    test("a receipt becomes a ready lead: answers, existing contact, identity, mapping, counter once, event stored", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, [
        { key: "email", label: "Email", type: "EMAIL", target: "email" },
      ])
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      const id = await accept(world, "9001")

      await process(id)
      await process(id)

      const row = await leadOf("9001")
      expect(row).toMatchObject({
        state: "ready",
        contactId: world.contact.contactId,
        matchedAutomationId: automationId,
        automationId: null,
        formName: "Form",
        engineProtocol: ADS_LEAD_PROTOCOL,
      })
      expect(row?.submittedAt).toBeTruthy()
      expect(row?.answers).toEqual(leadResponse(world.psid).field_data)
      expect(row?.processingToken).toBeNull()
      expect(await counterOf(automationId)).toBe(1)
      expect(graph.getLead).toHaveBeenCalledTimes(1)
      expect(
        await rowsOf(sql`
          SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = '9001' AND "contactId" = ${world.contact.contactId}::bigint
        `),
      ).toHaveLength(1)
      expect(
        await rowsOf(
          sql`SELECT 1 FROM "AdsLeadMappingOp" WHERE "leadId" = ${id}::bigint AND "fieldKey" = 'email'`,
        ),
      ).toHaveLength(1)
      const events = await rowsOf(
        sql`SELECT "kind", "dispatchedAt" FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
      )
      expect(events).toEqual([{ kind: "received", dispatchedAt: null }])
      // Told once, with the inbox the contact came through; the second run found the step done.
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledTimes(1)
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledWith(
        world.workspaceId,
        world.contact.contactId,
        expect.objectContaining({
          leadId: id,
          network: "meta",
          source: "form",
          formId: "8001",
        }),
        world.contact.contactInboxId,
      )
    })

    test("a trigger queue that is down fails the run and keeps the lead retryable; the retry tells the trigger once", async () => {
      const world = await buildWorld()
      await seedAutomation(world, [])
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      const id = await accept(world, "9810")
      eventMocks.emitLeadReceived.mockRejectedValueOnce(new Error("redis down"))

      await process(id)
      expect(await leadOf("9810")).toMatchObject({ state: "failed" })
      expect(
        await rowsOf(
          sql`SELECT 1 FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
        ),
      ).toHaveLength(0)

      await makeDue(id)
      await process(id)

      expect(await leadOf("9810")).toMatchObject({ state: "ready" })
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledTimes(2)
    })

    test("a lead with no contact tells no trigger", async () => {
      const world = await buildWorld()
      await seedAutomation(world, [])
      graph.getLead.mockResolvedValue(leadResponse(null))
      const id = await accept(world, "9811")

      await process(id)

      expect(await leadOf("9811")).toMatchObject({ state: "ready" })
      expect(eventMocks.emitLeadReceived).not.toHaveBeenCalled()
    })

    test("a lead of a new person creates the contact and links it atomically; a lead with no PSID is kept without a contact", async () => {
      const world = await buildWorld()
      await seedAutomation(world, [])
      const newPsid = numericId()
      graph.getLead.mockResolvedValueOnce(leadResponse(newPsid))
      graph.getLead.mockResolvedValueOnce(leadResponse(null))
      const created = await accept(world, "9002")
      const noPsid = await accept(world, "9003")

      await process(created)
      await process(noPsid)

      const createdRow = await leadOf("9002")
      expect(createdRow?.state).toBe("ready")
      expect(createdRow?.contactId).toBeTruthy()
      expect(createdRow?.contactId).not.toBe(world.contact.contactId)
      expect(
        await rowsOf(sql`
          SELECT 1 FROM "AdsLeadIdentity" WHERE "leadgenId" = '9002' AND "contactId" = ${createdRow?.contactId}::bigint
        `),
      ).toHaveLength(1)
      expect(await leadOf("9003")).toMatchObject({
        state: "ready",
        contactId: null,
      })
    })

    test("a failed fetch keeps the row retryable (never deleted), and the retry stores exactly one lead", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, [])
      graph.getLead.mockRejectedValueOnce(
        Object.assign(new Error("graph 500"), { code: 2 }),
      )
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      const id = await accept(world, "9004")

      await process(id)

      expect(await leadOf("9004")).toMatchObject({
        state: "failed",
        failureClass: "retryable",
        failureReason: "graph:2",
      })
      expect(await counterOf(automationId)).toBe(0)

      await makeDue(id)
      await process(id)

      expect(await leadOf("9004")).toMatchObject({
        state: "ready",
        failureClass: null,
      })
      expect(await counterOf(automationId)).toBe(1)
    })

    test("a field that cannot be applied leaves the lead partial, names it, and a retry applies only what is missing", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, [
        { key: "email", label: "Email", type: "EMAIL", target: "email" },
        {
          key: "salary",
          label: "Salary",
          type: "CUSTOM",
          target: "no-such-field",
        },
      ])
      graph.getLead.mockResolvedValue({
        ...leadResponse(world.psid),
        field_data: [
          ...leadResponse(world.psid).field_data,
          { name: "salary", values: ["10"] },
        ],
      })
      const id = await accept(world, "9005")

      await process(id)

      expect(await leadOf("9005")).toMatchObject({
        state: "partial",
        failureReason: "mapping:salary",
      })
      expect(await counterOf(automationId)).toBe(0)
      // The applied field stays reserved, the failed one was given back.
      const ops = await rowsOf(
        sql`SELECT "fieldKey" FROM "AdsLeadMappingOp" WHERE "leadId" = ${id}::bigint`,
      )
      expect(ops).toEqual([{ fieldKey: "email" }])

      await db.execute(sql`
        UPDATE "FacebookLeadAdsAutomation" SET "fieldMapping" = '[{"key":"email","label":"Email","type":"EMAIL","target":"email"}]'::jsonb
        WHERE "id" = ${automationId}::bigint
      `)
      await makeDue(id)
      await process(id)

      expect(await leadOf("9005")).toMatchObject({
        state: "ready",
        failureReason: null,
      })
      expect(await counterOf(automationId)).toBe(1)
    })

    test("a field that can never be applied is given up on after many failed mappings, the lead kept ready with the reason", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, [
        {
          key: "salary",
          label: "Salary",
          type: "CUSTOM",
          target: "no-such-field",
        },
      ])
      graph.getLead.mockResolvedValue({
        ...leadResponse(world.psid),
        field_data: [
          ...leadResponse(world.psid).field_data,
          { name: "salary", values: ["10"] },
        ],
      })
      const id = await accept(world, "9011")
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "steps" = '{"mappingFailures":19}'::jsonb WHERE "id" = ${id}::bigint`,
      )

      await process(id)

      expect(await leadOf("9011")).toMatchObject({
        state: "ready",
        failureReason: "mapping:salary",
      })
      expect(await counterOf(automationId)).toBe(1)
    })

    describe("ingress: the signed webhook stores the receipt before it answers, then the engine processes it", () => {
      const SECRET = "ingress-secret"

      /** A signed Meta `leadgen` webhook through the real Messenger handler; its queue is the builder's ingress. */
      const deliver = async (
        world: World,
        leadgenIds: string[],
        stamp = true,
      ) => {
        const body = JSON.stringify({
          object: "page",
          entry: [
            {
              id: world.pageId,
              time: 1_792_751_096_000,
              changes: leadgenIds.map((leadgenId) => ({
                field: "leadgen",
                value: {
                  leadgen_id: leadgenId,
                  form_id: "8001",
                  page_id: world.pageId,
                },
              })),
            },
          ],
        })
        const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`
        const queue = {
          add: async (
            _name: string,
            job: { data: IntegrationJobProcessLeadgen["data"] },
          ) => {
            // What the builder's ingress does with a route that owns the Page (or one that cannot be vouched for).
            const data = stamp
              ? stamped(world, job.data.leadgenId)
              : { ...job.data }
            await acceptLeadgenAtIngress({
              workspaceId: world.workspaceId,
              data,
              state: stamp ? "received" : "quarantined",
            })
          },
        }
        return await messengerIntegration.handleRequest({
          config: { clientSecret: SECRET, verifyToken: "verify" },
          req: new Request("https://example.test/webhook", {
            method: "POST",
            headers: { "x-hub-signature-256": signature },
            body,
          }),
          queue,
        } as never)
      }

      test("receipts mode: one stored receipt per lead (a redelivery dedupes), brought forward once, then processed to ready", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const intake = vi.spyOn(adsLeadIntakeQueue, "add")

        await deliver(world, ["9101"])
        await deliver(world, ["9101"])

        const stored = await rowsOf(
          sql`SELECT "id"::text AS "id", "state" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = '9101'`,
        )
        expect(stored).toHaveLength(1)
        expect(stored[0]?.state).toBe("received")
        const jobIds = intake.mock.calls.map((call) => call[2]?.jobId)
        expect(new Set(jobIds)).toEqual(
          new Set([`ads-lead-intake-${stored[0]?.id}`]),
        )

        await process(stored[0]?.id as string)

        expect((await leadOf("9101"))?.state).toBe("ready")
        expect(await counterOf(automationId)).toBe(1)
        intake.mockRestore()
      })

      test("legacy mode: the ingress stores nothing and leaves the delivery to the first processor", async () => {
        const world = await buildWorld()
        await setMode("legacy")
        const intake = vi.spyOn(adsLeadIntakeQueue, "add")

        await deliver(world, ["9102"])

        expect(await leadOf("9102")).toBeUndefined()
        expect(intake).not.toHaveBeenCalled()
        intake.mockRestore()
      })

      test("a delivery nothing vouches for is stored quarantined, not processed, and not brought forward", async () => {
        const world = await buildWorld()
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const intake = vi.spyOn(adsLeadIntakeQueue, "add")

        await deliver(world, ["9103"], false)

        expect(await leadOf("9103")).toMatchObject({
          state: "quarantined",
          workspaceId: world.workspaceId,
        })
        expect(intake).not.toHaveBeenCalled()
        expect(graph.getLead).not.toHaveBeenCalled()
        intake.mockRestore()
      })

      test("a storage failure reaches the caller (the builder answers 5xx), and an erased lead is dropped without a receipt", async () => {
        const world = await buildWorld()
        const failing = vi
          .spyOn(facebookLeadAdsLeadService, "acceptReceipt")
          .mockRejectedValueOnce(new Error("db down"))

        await expect(deliver(world, ["9104"])).rejects.toBeDefined()
        failing.mockRestore()

        await db.execute(
          sql`INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId") VALUES (${world.workspaceId}::bigint, 'meta', '9105')`,
        )
        await deliver(world, ["9105"])
        expect(await leadOf("9105")).toBeUndefined()
      })
    })

    test("a delivery stamped by a route that is not this Page's is ended without a fetch", async () => {
      const world = await buildWorld()
      const { acceptLeadgenReceipt } = await import(
        "../../src/integration/handlers/lead-ads/receipt"
      )
      await acceptLeadgenReceipt(stamped(world, "9006"))
      const id = (await leadOf("9006"))?.id as string
      // The Page was rebound to another app after the receipt was stored.
      await db.execute(sql`
        UPDATE "FacebookLeadAdsLead"
        SET "route" = jsonb_set("route", '{receiptScope,appId}', '"other-app"')
        WHERE "id" = ${id}::bigint
      `)

      await process(id)

      expect(await leadOf("9006")).toMatchObject({
        state: "failed",
        failureClass: "permanent",
        failureReason: "rebound",
      })
      expect(graph.getLead).not.toHaveBeenCalled()
    })

    test("a lead erased while it waited is scrubbed at the claim, with no fetch and no contact", async () => {
      const world = await buildWorld()
      await seedAutomation(world, [])
      const id = await accept(world, "9007")
      await db.execute(sql`
        INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId") VALUES (${world.workspaceId}::bigint, 'meta', '9007')
      `)

      await process(id)

      expect(await leadOf("9007")).toMatchObject({
        answers: null,
        contactId: null,
      })
      expect((await leadOf("9007"))?.erasedAt).toBeTruthy()
      expect(graph.getLead).not.toHaveBeenCalled()
    })

    test("a flip with a first-processor attempt in flight: the receipt waits, then is a duplicate once the attempt finishes", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, [])
      await setMode("legacy")
      const claim = await facebookLeadAdsLeadService.claim({
        automationId,
        workspaceId: world.workspaceId,
        leadgenId: "9008",
        formId: "8001",
        route: {
          integrationType: "messenger",
          integrationIdentifier: world.pageId,
          pageId: world.pageId,
          formId: "8001",
        },
      })
      await setMode("receipts")
      const id = await accept(world, "9008")

      await process(id)
      expect(
        await rowsOf(
          sql`SELECT "state" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        ),
      ).toEqual([{ state: "received" }])

      await facebookLeadAdsLeadService.markAttemptDone({
        id: (claim as { id: string }).id,
      })
      await makeDue(id)
      await process(id)

      expect(
        await rowsOf(
          sql`SELECT "state", "duplicateOf"::text AS "duplicateOf" FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        ),
      ).toEqual([{ state: "ready", duplicateOf: (claim as { id: string }).id }])
      expect(graph.getLead).not.toHaveBeenCalled()
    })

    test("the scanner takes due receipts only, in either mode, and does nothing while the engine is switched off", async () => {
      const world = await buildWorld()
      await seedAutomation(world, [])
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      const { runAdsLeadReceiptScan } = await import(
        "../../src/integration/handlers/lead-ads/receipt-scanner"
      )
      const due = await accept(world, "9009")
      const future = await accept(world, "9010")
      await makeDue(due)
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "nextAttemptAt" = now() + interval '1 hour' WHERE "id" = ${future}::bigint`,
      )

      vi.stubEnv("ADS_LEADS_DISABLED", "true")
      await expect(runAdsLeadReceiptScan()).resolves.toEqual({ processed: 0 })
      vi.unstubAllEnvs()
      expect((await leadOf("9009"))?.state).toBe("received")

      await setMode("legacy")
      await expect(runAdsLeadReceiptScan()).resolves.toMatchObject({
        processed: expect.any(Number),
      })

      expect((await leadOf("9009"))?.state).toBe("ready")
      expect((await leadOf("9010"))?.state).toBe("received")
    })

    describe("test leads", () => {
      const noSideEffects = async (
        world: World,
        id: string,
        automationId: string,
      ) => {
        expect(eventMocks.emitLeadReceived).not.toHaveBeenCalled()
        expect(
          await rowsOf(
            sql`SELECT 1 FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
          ),
        ).toHaveLength(0)
        expect(await counterOf(automationId)).toBe(0)
        expect(
          await rowsOf(
            sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "workspaceId" = ${world.workspaceId}::bigint`,
          ),
        ).toHaveLength(0)
      }
      const recordIntent = async (
        world: World,
        leadgenId: string | null,
        formKey = "8001",
      ) => {
        await db.execute(sql`
          INSERT INTO "AdsLeadTestIntent" ("id", "workspaceId", "network", "formKey", "leadgenId", "resolvedAt")
          VALUES (${createId()}::bigint, ${world.workspaceId}::bigint, 'meta', ${formKey}, ${leadgenId}, ${leadgenId ? sql`now()` : null})
        `)
      }

      test("a test lead we asked for is kept with its answers and no contact, counter, event or trigger", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        await recordIntent(world, "9901")
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const id = await accept(world, "9901")

        await process(id)

        expect(await leadOf("9901")).toMatchObject({
          state: "ready",
          isTest: true,
          testStatus: "test",
          contactId: null,
        })
        expect((await leadOf("9901"))?.answers).toEqual(
          leadResponse(world.psid).field_data,
        )
        await noSideEffects(world, id, automationId)
      })

      test("a webhook that beats the create answer waits, and is a test once the answer is recorded", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        await recordIntent(world, null)
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const id = await accept(world, "9902")

        await process(id)
        expect(await leadOf("9902")).toMatchObject({
          state: "failed",
          failureClass: "retryable",
          failureReason: "testPending",
        })
        await noSideEffects(world, id, automationId)

        await db.execute(
          sql`UPDATE "AdsLeadTestIntent" SET "leadgenId" = '9902', "resolvedAt" = now() WHERE "workspaceId" = ${world.workspaceId}::bigint`,
        )
        await makeDue(id)
        await process(id)

        expect(await leadOf("9902")).toMatchObject({
          state: "ready",
          isTest: true,
        })
        await noSideEffects(world, id, automationId)
      })

      test("a lead with an ad is never held back or taken for a test", async () => {
        const world = await buildWorld()
        await seedAutomation(world, [])
        await recordIntent(world, null)
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const id = await accept(world, "9903", { adgroupId: "5551" })

        await process(id)

        expect(await leadOf("9903")).toMatchObject({
          state: "ready",
          isTest: false,
          contactId: world.contact.contactId,
        })
        expect(forms.listTestLeads).not.toHaveBeenCalled()
      })

      test("a test made in Meta's Testing Tool is verified on the form's test-lead list", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockResolvedValue([{ id: "9904" }])
        const id = await accept(world, "9904")

        await process(id)

        expect(forms.listTestLeads).toHaveBeenCalledWith(
          "8001",
          expect.any(String),
          expect.any(String),
        )
        expect(await leadOf("9904")).toMatchObject({
          state: "ready",
          isTest: true,
        })
        await noSideEffects(world, id, automationId)
      })

      test("an organic lead with no ad that is not on the test list is a real lead", async () => {
        const world = await buildWorld()
        await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockResolvedValue([{ id: "something-else" }])
        const id = await accept(world, "9905")

        await process(id)

        expect(await leadOf("9905")).toMatchObject({
          state: "ready",
          isTest: false,
          contactId: world.contact.contactId,
        })
      })

      test.each([
        ["throttled", { code: 80_005, httpStatusCode: 400 }],
        ["refused for permission", { code: 200, httpStatusCode: 403 }],
        ["failing", { code: 2, httpStatusCode: 500 }],
      ])("a test-lead list that is %s retries the lead and takes no side effect", async (_label, failure) => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockRejectedValueOnce(
          Object.assign(new Error("graph"), failure),
        )
        const id = await accept(world, `99${failure.code}`)

        await process(id)

        expect(await leadOf(`99${failure.code}`)).toMatchObject({
          state: "failed",
          failureClass: "retryable",
        })
        await noSideEffects(world, id, automationId)
      })

      test("a refused list that does not say it is unsupported retries instead of keeping the lead as real", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockRejectedValue(
          Object.assign(new Error("(#100) Invalid parameter"), {
            code: 100,
            httpStatusCode: 400,
          }),
        )
        const id = await accept(world, "9908")

        await process(id)

        expect(await leadOf("9908")).toMatchObject({
          state: "failed",
          failureClass: "retryable",
        })
        await noSideEffects(world, id, automationId)
      })

      test("a throttled read of a known test lead retries, keeping its answers for later", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        await recordIntent(world, "9909")
        graph.getLead.mockRejectedValueOnce(
          Object.assign(new Error("throttled"), {
            code: 80_005,
            httpStatusCode: 400,
          }),
        )
        const id = await accept(world, "9909")

        await process(id)

        // Already a test while it waits, so it never shows among the real leads.
        expect(await leadOf("9909")).toMatchObject({
          state: "failed",
          failureClass: "retryable",
          isTest: true,
        })
        await noSideEffects(world, id, automationId)
      })

      test("a test deleted and remembered while the test-lead list was being read is still a test", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockImplementation(async () => {
          await recordIntent(world, "9910")
          return []
        })
        const id = await accept(world, "9910")

        await process(id)

        expect(await leadOf("9910")).toMatchObject({
          state: "ready",
          isTest: true,
        })
        await noSideEffects(world, id, automationId)
      })

      test("a list the edge does not support keeps the lead as a real lead", async () => {
        const world = await buildWorld()
        await seedAutomation(world, [])
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        forms.listTestLeads.mockRejectedValue(
          Object.assign(new Error("Unsupported get request"), {
            code: 100,
            httpStatusCode: 400,
          }),
        )
        const id = await accept(world, "9906")

        await process(id)

        expect(await leadOf("9906")).toMatchObject({
          state: "ready",
          isTest: false,
        })
      })

      test("a test lead deleted at Meta before it was read is still finished as a test", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, [])
        await recordIntent(world, "9907")
        graph.getLead.mockRejectedValue(
          Object.assign(new Error("(#803) object does not exist"), {
            code: 803,
          }),
        )
        const id = await accept(world, "9907")

        await process(id)

        expect(await leadOf("9907")).toMatchObject({
          state: "ready",
          isTest: true,
        })
        await noSideEffects(world, id, automationId)
      })
    })
  },
)
