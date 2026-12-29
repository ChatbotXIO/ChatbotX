import { storeGoogleLead } from "@chatbotx.io/business/ads-lead/google-intake"
import { parseGoogleLeadBody } from "@chatbotx.io/business/ads-lead/google-lead-payload"
import { adsLeadWebhookEndpointService } from "@chatbotx.io/business/ads-lead/webhook-endpoint"
import { db, sql } from "@chatbotx.io/database/client"
import { adsLeadWebhookEndpointRepository } from "@chatbotx.io/database/repositories/ads-lead/webhook-endpoint"
import {
  contactModel,
  integrationGoogleAdsModel,
  integrationModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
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
import { numericId, seedWorkspace, uniq } from "./support/seed"

const eventMocks = vi.hoisted(() => ({ emitLeadReceived: vi.fn() }))
vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitLeadReceived: eventMocks.emitLeadReceived,
}))

const rowsOf = async (text: ReturnType<typeof sql>) =>
  (await db.execute<Record<string, unknown>>(text)).rows

const buildWorld = async () => {
  const { workspace } = await seedWorkspace()
  const customerId = numericId()
  const [integration] = await db
    .insert(integrationModel)
    .values({ workspaceId: workspace.id, integrationType: "google-ads" })
    .returning({ id: integrationModel.id })
  await db.insert(integrationGoogleAdsModel).values({
    workspaceId: workspace.id,
    integrationId: integration?.id as string,
    auth: {},
    customerId,
  })
  const created = await adsLeadWebhookEndpointService.createForGoogle({
    workspaceId: workspace.id,
  })
  const endpoint = await adsLeadWebhookEndpointRepository.findByPublicId(
    created.publicId,
  )
  return {
    workspaceId: workspace.id,
    customerId,
    endpoint: endpoint as NonNullable<typeof endpoint>,
  }
}
type World = Awaited<ReturnType<typeof buildWorld>>

const seedContactWith = async (
  world: World,
  fields: { phoneNumber?: string; email?: string },
) => {
  const id = createId()
  await db.insert(contactModel).values({
    id,
    workspaceId: world.workspaceId,
    firstName: "Known",
    ...fields,
  })
  return id
}

describe.skipIf(!hasThrowawayDatabase())(
  "Google lead receipts: stored whole, then linked to an existing contact and announced",
  () => {
    beforeAll(assertThrowawayDatabase)
    afterAll(async () => {
      await db.execute(
        sql`UPDATE "AdsLeadRollout" SET "mode" = 'legacy' WHERE "id" = 1`,
      )
      await closeDatabase()
    })
    beforeEach(async () => {
      eventMocks.emitLeadReceived.mockReset()
      eventMocks.emitLeadReceived.mockResolvedValue(undefined)
      await db.execute(
        sql`UPDATE "AdsLeadRollout" SET "mode" = 'receipts', "quietUntil" = NULL WHERE "id" = 1`,
      )
    })

    const receive = async (
      world: World,
      leadId: string,
      columns: { column_id: string; string_value: string }[],
      extra: Record<string, unknown> = {},
    ) => {
      const payload = parseGoogleLeadBody(
        JSON.stringify({
          lead_id: leadId,
          google_key: "k",
          form_id: "8001",
          campaign_id: "9001",
          user_column_data: columns,
          ...extra,
        }),
      )
      if (!payload) {
        throw new Error("not a lead")
      }
      await storeGoogleLead({ endpoint: world.endpoint, payload })
      const [row] = await rowsOf(
        sql`SELECT "id"::text AS "id" FROM "FacebookLeadAdsLead" WHERE "leadgenId" = ${leadId} AND "workspaceId" = ${world.workspaceId}::bigint`,
      )
      return row?.id as string
    }
    const process = async (id: string) => {
      const { processReceipt } = await import(
        "../../src/integration/handlers/lead-ads/receipt-processor"
      )
      await processReceipt(id)
    }
    const leadOf = async (id: string) =>
      (
        await rowsOf(
          sql`SELECT * FROM "FacebookLeadAdsLead" WHERE "id" = ${id}::bigint`,
        )
      )[0]
    const contactCount = async (world: World) =>
      (
        await rowsOf(
          sql`SELECT count(*)::int AS "count" FROM "Contact" WHERE "workspaceId" = ${world.workspaceId}::bigint`,
        )
      )[0]?.count

    test("a lead is linked to the contact with its phone (any stored format), announced once, and its event stored", async () => {
      const world = await buildWorld()
      const contactId = await seedContactWith(world, {
        phoneNumber: "84901234567",
      })
      const id = await receive(world, uniq("g"), [
        { column_id: "PHONE_NUMBER", string_value: "+84901234567" },
        { column_id: "FULL_NAME", string_value: "An" },
      ])

      await process(id)
      await process(id)

      expect(await leadOf(id)).toMatchObject({
        state: "ready",
        network: "google",
        contactId,
        matchedAutomationId: null,
        automationId: null,
        isTest: false,
      })
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledTimes(1)
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledWith(
        world.workspaceId,
        contactId,
        expect.objectContaining({
          leadId: id,
          network: "google",
          adNetwork: "google",
          adAccountId: world.customerId,
          formId: "8001",
        }),
        undefined,
      )
      const events = await rowsOf(
        sql`SELECT "kind" FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
      )
      expect(events).toEqual([{ kind: "received" }])
      expect(
        await rowsOf(
          sql`SELECT 1 FROM "AdsLeadIdentity" WHERE "network" = 'google' AND "contactId" = ${contactId}::bigint`,
        ),
      ).toHaveLength(1)
    })

    test("an email finds the contact when no phone was given", async () => {
      const world = await buildWorld()
      const contactId = await seedContactWith(world, {
        email: "An_Lee@Example.test",
      })
      const id = await receive(world, uniq("g"), [
        { column_id: "EMAIL", string_value: "an_lee@example.test" },
      ])
      await process(id)
      expect((await leadOf(id))?.contactId).toBe(contactId)
    })

    test("a business phone or email finds the contact too", async () => {
      const world = await buildWorld()
      const byPhone = await seedContactWith(world, {
        phoneNumber: "84911111111",
      })
      const byEmail = await seedContactWith(world, {
        email: "boss@example.test",
      })
      const phoneLead = await receive(world, uniq("g"), [
        { column_id: "WORK_PHONE", string_value: "+84911111111" },
      ])
      const emailLead = await receive(world, uniq("g"), [
        { column_id: "WORK_EMAIL", string_value: "boss@example.test" },
      ])
      await process(phoneLead)
      await process(emailLead)
      expect((await leadOf(phoneLead))?.contactId).toBe(byPhone)
      expect((await leadOf(emailLead))?.contactId).toBe(byEmail)
    })

    test("a lead nobody matches is kept without a contact, tells no trigger, and creates no contact", async () => {
      const world = await buildWorld()
      const before = await contactCount(world)
      const id = await receive(world, uniq("g"), [
        { column_id: "EMAIL", string_value: "stranger@example.test" },
      ])
      await process(id)
      expect(await leadOf(id)).toMatchObject({
        state: "ready",
        contactId: null,
      })
      expect(eventMocks.emitLeadReceived).not.toHaveBeenCalled()
      expect(await contactCount(world)).toBe(before)
    })

    test("a test lead completes with no contact, no trigger and no event", async () => {
      const world = await buildWorld()
      await seedContactWith(world, { email: "an@example.test" })
      const id = await receive(
        world,
        uniq("g"),
        [{ column_id: "EMAIL", string_value: "an@example.test" }],
        { is_test: true },
      )
      await process(id)
      expect(await leadOf(id)).toMatchObject({
        state: "ready",
        isTest: true,
        contactId: null,
      })
      expect(eventMocks.emitLeadReceived).not.toHaveBeenCalled()
      expect(
        await rowsOf(
          sql`SELECT 1 FROM "AdsLeadEvent" WHERE "leadId" = ${id}::bigint`,
        ),
      ).toHaveLength(0)
    })

    test("a trigger queue that is down keeps the lead retryable, and the retry announces once", async () => {
      const world = await buildWorld()
      const contactId = await seedContactWith(world, {
        email: "an@example.test",
      })
      const id = await receive(world, uniq("g"), [
        { column_id: "EMAIL", string_value: "an@example.test" },
      ])
      eventMocks.emitLeadReceived.mockRejectedValueOnce(new Error("queue down"))
      await process(id)
      expect((await leadOf(id))?.state).toBe("failed")
      await db.execute(
        sql`UPDATE "FacebookLeadAdsLead" SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = ${id}::bigint`,
      )
      await process(id)
      expect(await leadOf(id)).toMatchObject({ state: "ready", contactId })
      expect(eventMocks.emitLeadReceived).toHaveBeenCalledTimes(2)
    })
  },
)
