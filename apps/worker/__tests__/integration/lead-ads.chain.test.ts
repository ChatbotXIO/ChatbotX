import { createHmac } from "node:crypto"
import { facebookLeadAdsLeadService } from "@chatbotx.io/business"
import {
  buildLeadReceiptScope,
  buildLeadRoute,
} from "@chatbotx.io/business/ads-lead/receipt-scope"
import { db, sql } from "@chatbotx.io/database/client"
import { ALL_FORMS_ID } from "@chatbotx.io/database/partials"
import { facebookLeadAdsAutomationModel } from "@chatbotx.io/database/schema"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { createId } from "@chatbotx.io/utils"
import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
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
import { renderForContact } from "./support/render"
import {
  numericId,
  seedContact,
  seedMessengerChannel,
  seedWorkspace,
  uniq,
} from "./support/seed"

// Only the outbound Graph calls are stubbed; webhook parsing, the job, the
// claim, the contact lookup and every write run for real on the throwaway DB.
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

const CLIENT_SECRET = "e2e-secret"
const LEAD_TEMPLATE =
  "[{{last_lead_id}}]/[{{last_form_id}}]/[{{last_form_name}}]/[{{last_adgroup_id}}]"

const finalAttemptJob = { attemptsMade: 1, opts: { attempts: 2 } } as Job

type LeadgenValue = {
  leadgen_id: string
  form_id: string
  page_id: string
  created_time?: number
  ad_id?: string
  adgroup_id?: string
}

/** A signed Meta `leadgen` webhook delivered to the real messenger handler. */
const deliverLeadgenWebhook = async (
  pageId: string,
  value: LeadgenValue,
): Promise<IntegrationJobProcessLeadgen["data"][]> => {
  const body = JSON.stringify({
    object: "page",
    entry: [
      {
        id: pageId,
        time: 1_792_751_096_000,
        changes: [{ field: "leadgen", value }],
      },
    ],
  })
  const signature = `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`
  const queued: IntegrationJobProcessLeadgen["data"][] = []
  const queue = {
    add: vi.fn((name: string, job: { data: unknown }) => {
      if (name === "processLeadgen") {
        queued.push(job.data as IntegrationJobProcessLeadgen["data"])
      }
      return Promise.resolve()
    }),
  }

  await messengerIntegration.handleRequest({
    config: { clientSecret: CLIENT_SECRET, verifyToken: "verify" },
    req: new Request(
      "https://example.test/api/integrations/messenger/webhook",
      {
        method: "POST",
        headers: { "x-hub-signature-256": signature },
        body,
      },
    ),
    queue,
  } as never)

  return queued
}

const leadResponse = (psid: string | null) => ({
  id: "lead",
  created_time: "2026-10-23T08:00:00+0000",
  field_data: [
    ...(psid
      ? [
          {
            name: "inbox_url",
            values: [
              `https://business.facebook.com/latest/${psid}?nav_ref=test`,
            ],
          },
        ]
      : []),
    { name: "full_name", values: ["Ada Lead"] },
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

/** What the builder's ingress stamps on a delivery from the platform route (or a credential owner's). */
const stampFor = (world: World, ownerUserId: string | null = null) =>
  buildLeadReceiptScope(
    { workspaceId: world.workspaceId, integrationId: world.integrationId },
    // The app id the seeded OAuth credentials carry.
    { ownerUserId, appId: "e2e-app" },
    ownerUserId ? "credentialOwner" : "platform",
  )

const stamped = (
  world: World,
  data: IntegrationJobProcessLeadgen["data"],
): IntegrationJobProcessLeadgen["data"] => ({
  ...data,
  receiptScope: stampFor(world),
})

const seedAutomation = async (
  world: World,
  input: { formId: string; formName: string | null },
) => {
  const id = createId()
  await db.insert(facebookLeadAdsAutomationModel).values({
    id,
    name: uniq("automation"),
    workspaceId: world.workspaceId,
    pageId: world.pageId,
    pageName: "Page",
    formId: input.formId,
    formName: input.formName,
    fieldMapping: [],
  })
  return id
}

const leadRows = (world: World) =>
  db.query.facebookLeadAdsLeadModel.findMany({
    where: { contactId: world.contact.contactId },
    orderBy: { createdAt: "asc" },
  })

const automationCounter = async (id: string) =>
  (
    await db.query.facebookLeadAdsAutomationModel.findFirst({
      where: { id },
    })
  )?.leadsHandledCount

const render = (world: World) =>
  renderForContact({
    contactId: world.contact.contactId,
    contactInboxId: world.contact.contactInboxId,
    text: LEAD_TEMPLATE,
  })

describe.skipIf(!hasThrowawayDatabase())(
  "Messenger Lead Ads: signed webhook to stored lead to rendered variables",
  () => {
    beforeAll(assertThrowawayDatabase)
    afterAll(closeDatabase)
    beforeEach(() => {
      graph.getLead.mockReset()
      graph.getLeadgenFormName.mockReset()
      // A page token without ad-account access: the names stay empty.
      graph.getLeadAdAttribution.mockReset()
      graph.getLeadAdAttribution.mockRejectedValue(new Error("graph #100"))
    })

    const run = async (
      world: World,
      value: Partial<LeadgenValue> & Pick<LeadgenValue, "leadgen_id">,
    ) => {
      const { processLeadgen } = await import(
        "../../src/integration/handlers/lead-ads"
      )
      const jobs = await deliverLeadgenWebhook(world.pageId, {
        form_id: "8001",
        page_id: world.pageId,
        ...value,
      })
      for (const data of jobs) {
        await processLeadgen(stamped(world, data), finalAttemptJob)
      }
      return jobs
    }

    test("specific-form automation: stores form, form name and adgroup, then renders them", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      const jobs = await run(world, {
        leadgen_id: "7001",
        ad_id: "6001",
        adgroup_id: "6002",
      })

      // What the webhook handler put on the queue.
      expect(jobs).toEqual([
        {
          integrationType: "messenger",
          integrationIdentifier: world.pageId,
          leadgenId: "7001",
          formId: "8001",
          adgroupId: "6002",
        },
      ])
      const rows = await leadRows(world)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        automationId,
        contactId: world.contact.contactId,
        leadgenId: "7001",
        formId: "8001",
        formName: "Specific Form",
        adgroupId: "6002",
      })
      expect(await automationCounter(automationId)).toBe(1)
      expect(graph.getLeadgenFormName).not.toHaveBeenCalled()
      expect(await render(world)).toBe("[7001]/[8001]/[Specific Form]/[6002]")
    })

    test("stores the lead's ad, ad set and campaign, then renders them", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Specific Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      graph.getLeadAdAttribution.mockResolvedValue({
        id: "7031",
        ad_id: "6001",
        ad_name: "Summer ad",
        adset_id: "5001",
        adset_name: "VN 18-35",
        campaign_id: "4001",
        campaign_name: "Summer sale",
      })

      await run(world, { leadgen_id: "7031", ad_id: "6001" })

      expect(
        await renderForContact({
          contactId: world.contact.contactId,
          contactInboxId: world.contact.contactInboxId,
          text: "[{{last_ad}}]/[{{last_ad_name}}]/[{{last_adset_id}}]/[{{last_adset_name}}]/[{{last_campaign_id}}]/[{{last_campaign_name}}]",
        }),
      ).toBe("[6001]/[Summer ad]/[5001]/[VN 18-35]/[4001]/[Summer sale]")
    })

    test("falls back to ad_id when the webhook carries no adgroup_id", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Specific Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await run(world, { leadgen_id: "7002", ad_id: "6001" })

      expect((await leadRows(world))[0]?.adgroupId).toBe("6001")
      expect(await render(world)).toBe("[7002]/[8001]/[Specific Form]/[6001]")
    })

    test("a job queued before the new fields existed stores nulls and renders blanks", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Specific Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      const { processLeadgen } = await import(
        "../../src/integration/handlers/lead-ads"
      )

      await processLeadgen(
        stamped(world, {
          integrationType: "messenger",
          integrationIdentifier: world.pageId,
          leadgenId: "7003",
          formId: "8001",
        }),
        finalAttemptJob,
      )

      expect((await leadRows(world))[0]?.adgroupId).toBeNull()
      expect(await render(world)).toBe("[7003]/[8001]/[Specific Form]/[]")
    })

    test("all-forms automation: reads the form name from the page's forms", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: ALL_FORMS_ID,
        formName: null,
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      graph.getLeadgenFormName.mockResolvedValue("Graph Form")

      await run(world, { leadgen_id: "7004", adgroup_id: "6002" })

      expect(graph.getLeadgenFormName).toHaveBeenCalledWith(
        world.pageId,
        "8001",
        "page-token",
        "v23.0",
      )
      expect((await leadRows(world))[0]?.formName).toBe("Graph Form")
      expect(await automationCounter(automationId)).toBe(1)
      expect(await render(world)).toBe("[7004]/[8001]/[Graph Form]/[6002]")
    })

    test("all-forms automation: a failing form lookup still stores the lead", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: ALL_FORMS_ID,
        formName: null,
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      graph.getLeadgenFormName.mockRejectedValue(new Error("graph #200"))

      await run(world, { leadgen_id: "7005", adgroup_id: "6002" })

      const [row] = await leadRows(world)
      expect(row).toMatchObject({ leadgenId: "7005", formName: null })
      expect(await automationCounter(automationId)).toBe(1)
      expect(await render(world)).toBe("[7005]/[8001]/[]/[6002]")
    })

    test("a duplicate delivery is a no-op: one lead, counter 1", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await run(world, { leadgen_id: "7006", adgroup_id: "6002" })
      await run(world, { leadgen_id: "7006", adgroup_id: "6002" })

      expect(await leadRows(world)).toHaveLength(1)
      expect(await automationCounter(automationId)).toBe(1)
      expect(graph.getLead).toHaveBeenCalledTimes(1)
    })

    test("a failing lead fetch releases the claim, and the retry then stores exactly one lead", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockRejectedValueOnce(new Error("graph 500"))
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await expect(
        run(world, { leadgen_id: "7007", adgroup_id: "6002" }),
      ).rejects.toThrow("graph 500")
      // Checked by automation, not by contact: a leaked claim has no contact.
      expect(
        await db.query.facebookLeadAdsLeadModel.findMany({
          where: { automationId },
        }),
      ).toHaveLength(0)
      expect(await automationCounter(automationId)).toBe(0)

      await run(world, { leadgen_id: "7007", adgroup_id: "6002" })

      expect(await leadRows(world)).toHaveLength(1)
      expect(await automationCounter(automationId)).toBe(1)
      expect(await render(world)).toBe("[7007]/[8001]/[Specific Form]/[6002]")
    })

    test("a lead without a PSID keeps its claim, links no contact and renders blanks", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockResolvedValue(leadResponse(null))

      await run(world, { leadgen_id: "7008", adgroup_id: "6002" })

      const claimed = await db.query.facebookLeadAdsLeadModel.findMany({
        where: { automationId },
      })
      expect(claimed).toHaveLength(1)
      expect(claimed[0]).toMatchObject({ leadgenId: "7008", contactId: null })
      expect(await automationCounter(automationId)).toBe(0)
      expect(await render(world)).toBe("[]/[]/[]/[]")
    })

    test("two leads of one contact: the newest wins, column by column from that row", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Old Form" })
      await seedAutomation(world, { formId: "8002", formName: "New Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await run(world, {
        leadgen_id: "7009",
        form_id: "8001",
        adgroup_id: "6001",
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      await run(world, {
        leadgen_id: "7010",
        form_id: "8002",
        adgroup_id: "6002",
      })

      expect(await leadRows(world)).toHaveLength(2)
      expect(await render(world)).toBe("[7010]/[8002]/[New Form]/[6002]")
    })

    test("another workspace's lead never leaks into this contact", async () => {
      const mine = await buildWorld()
      const theirs = await buildWorld()
      await seedAutomation(mine, { formId: "8001", formName: "Mine" })
      await seedAutomation(theirs, { formId: "8001", formName: "Theirs" })
      graph.getLead.mockImplementation(async (leadgenId: string) =>
        leadResponse(leadgenId === "7011" ? mine.psid : theirs.psid),
      )

      await run(mine, { leadgen_id: "7011", adgroup_id: "6001" })
      await run(theirs, { leadgen_id: "7012", adgroup_id: "6002" })

      expect(await render(mine)).toBe("[7011]/[8001]/[Mine]/[6001]")
      expect(await render(theirs)).toBe("[7012]/[8001]/[Theirs]/[6002]")
    })

    test("a webhook value with a wrongly typed id is dropped: no job, no lead", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Specific Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      const jobs = await deliverLeadgenWebhook(world.pageId, {
        leadgen_id: 7014 as unknown as string,
        form_id: "8001",
        page_id: world.pageId,
      })

      expect(jobs).toHaveLength(0)
      expect(graph.getLead).not.toHaveBeenCalled()
      expect(await leadRows(world)).toHaveLength(0)
    })

    test("unknown extra fields in the webhook value are ignored", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Specific Form" })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      const jobs = await deliverLeadgenWebhook(world.pageId, {
        leadgen_id: "7015",
        form_id: "8001",
        page_id: world.pageId,
        unknown_extra: "ignored",
      } as LeadgenValue)

      expect(jobs).toHaveLength(1)
      expect(jobs[0]).toEqual({
        integrationType: "messenger",
        integrationIdentifier: world.pageId,
        leadgenId: "7015",
        formId: "8001",
      })
    })

    test("concurrent duplicate deliveries store one lead and bump the counter once", async () => {
      const world = await buildWorld()
      const automationId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await Promise.all([
        run(world, { leadgen_id: "7016", adgroup_id: "6002" }),
        run(world, { leadgen_id: "7016", adgroup_id: "6002" }),
        run(world, { leadgen_id: "7016", adgroup_id: "6002" }),
      ])

      expect(await leadRows(world)).toHaveLength(1)
      expect(await automationCounter(automationId)).toBe(1)
      expect(graph.getLead).toHaveBeenCalledTimes(1)
    })

    test("a specific-form automation wins over an all-forms one for the same page", async () => {
      const world = await buildWorld()
      const specificId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      const allFormsId = await seedAutomation(world, {
        formId: ALL_FORMS_ID,
        formName: null,
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await run(world, { leadgen_id: "7017", adgroup_id: "6002" })

      expect(await automationCounter(specificId)).toBe(1)
      expect(await automationCounter(allFormsId)).toBe(0)
      expect(graph.getLeadgenFormName).not.toHaveBeenCalled()
      expect(await render(world)).toBe("[7017]/[8001]/[Specific Form]/[6002]")
    })

    test("a lead from another form falls back to the all-forms automation and resolves the name", async () => {
      const world = await buildWorld()
      const specificId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      const allFormsId = await seedAutomation(world, {
        formId: ALL_FORMS_ID,
        formName: null,
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      graph.getLeadgenFormName.mockImplementation(
        (_pageId: string, formId: string) =>
          Promise.resolve(formId === "8999" ? "Other Form" : undefined),
      )

      await run(world, {
        leadgen_id: "7018",
        form_id: "8999",
        adgroup_id: "6002",
      })

      expect(graph.getLeadgenFormName).toHaveBeenCalledWith(
        world.pageId,
        "8999",
        expect.anything(),
        expect.anything(),
      )
      expect(await automationCounter(specificId)).toBe(0)
      expect(await automationCounter(allFormsId)).toBe(1)
      expect(await render(world)).toBe("[7018]/[8999]/[Other Form]/[6002]")
    })

    test("precedence holds whichever automation was created first", async () => {
      const world = await buildWorld()
      const allFormsId = await seedAutomation(world, {
        formId: ALL_FORMS_ID,
        formName: null,
      })
      const specificId = await seedAutomation(world, {
        formId: "8001",
        formName: "Specific Form",
      })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))

      await run(world, { leadgen_id: "7019", adgroup_id: "6002" })

      expect(await automationCounter(specificId)).toBe(1)
      expect(await automationCounter(allFormsId)).toBe(0)
    })

    test("a newest lead with no form name or adgroup renders blanks, not the older lead's", async () => {
      const world = await buildWorld()
      await seedAutomation(world, { formId: "8001", formName: "Old Form" })
      await seedAutomation(world, { formId: ALL_FORMS_ID, formName: null })
      graph.getLead.mockResolvedValue(leadResponse(world.psid))
      graph.getLeadgenFormName.mockResolvedValue(undefined)

      await run(world, {
        leadgen_id: "7020",
        form_id: "8001",
        adgroup_id: "6001",
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      await run(world, { leadgen_id: "7021", form_id: "8002" })

      expect(await render(world)).toBe("[7021]/[8002]/[]/[]")
    })

    test("a page with no matching automation stores nothing and never calls Graph", async () => {
      const world = await buildWorld()

      const jobs = await run(world, { leadgen_id: "7013", adgroup_id: "6001" })

      expect(jobs).toHaveLength(1)
      expect(graph.getLead).not.toHaveBeenCalled()
      expect(await leadRows(world)).toHaveLength(0)
      expect(await render(world)).toBe("[]/[]/[]/[]")
    })

    describe("release 1a processor on the production path", () => {
      const NEW_PSID_LEAD = (psid: string) => leadResponse(psid)

      const tombstone = (world: World, leadgenId: string) =>
        db.execute(sql`
          INSERT INTO "AdsLeadErasure" ("workspaceId", "network", "leadgenId")
          VALUES (${world.workspaceId}::bigint, 'meta', ${leadgenId})
        `)

      const identityRows = async (leadgenId: string) =>
        (
          await db.execute<{ contactId: string }>(sql`
            SELECT "contactId" FROM "AdsLeadIdentity"
            WHERE "network" = 'meta' AND "leadgenId" = ${leadgenId}
          `)
        ).rows

      const leadsOfIdentity = (leadgenId: string) =>
        db.query.facebookLeadAdsLeadModel.findMany({ where: { leadgenId } })

      const setRolloutMode = (mode: "legacy" | "receipts") =>
        db.execute(
          sql`UPDATE "AdsLeadRollout" SET "mode" = ${mode} WHERE "id" = 1`,
        )

      const contactCount = async (world: World) =>
        (
          await db.execute<{ count: string }>(sql`
            SELECT count(*) AS count FROM "Contact" WHERE "workspaceId" = ${world.workspaceId}::bigint
          `)
        ).rows[0]?.count

      beforeEach(() => {
        // A page token has no profile API in the test: the creation continues without it.
        vi.spyOn(messengerIntegration, "runChannelHandler").mockRejectedValue(
          new Error("graph profile down"),
        )
      })

      test("the claim is stamped, heartbeated and finished, and the existing contact's identity is recorded", async () => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        graph.getLead.mockResolvedValue(leadResponse(world.psid))

        await run(world, { leadgen_id: "7101", adgroup_id: "6002" })

        const [row] = await leadsOfIdentity("7101")
        expect(row).toMatchObject({
          state: "legacy",
          engineProtocol: 1,
          network: "meta",
          workspaceId: world.workspaceId,
          contactId: world.contact.contactId,
        })
        expect(row?.legacyHeartbeatAt).toBeTruthy()
        expect(row?.legacyDoneAt).toBeTruthy()
        expect(row?.legacySupersededAt).toBeNull()
        expect(await identityRows("7101")).toEqual([
          { contactId: world.contact.contactId },
        ])
      })

      test("a brand-new contact gets its identity in the same commit, and the lead links to it", async () => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        const newPsid = numericId()
        graph.getLead.mockResolvedValue(NEW_PSID_LEAD(newPsid))

        await run(world, { leadgen_id: "7102" })

        const created = await db.query.contactInboxModel.findFirst({
          where: { inboxId: world.inboxId, sourceId: newPsid },
        })
        expect(created).toBeTruthy()
        const [row] = await leadsOfIdentity("7102")
        expect(row?.contactId).toBe(created?.contactId)
        expect(await identityRows("7102")).toEqual([
          { contactId: created?.contactId },
        ])
        expect(row?.legacyDoneAt).toBeTruthy()
      })

      test("an erased identity redelivered is skipped: nothing stored, nothing fetched, no error", async () => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        await tombstone(world, "7103")
        graph.getLead.mockResolvedValue(leadResponse(world.psid))

        await expect(run(world, { leadgen_id: "7103" })).resolves.toHaveLength(
          1,
        )

        expect(await leadsOfIdentity("7103")).toHaveLength(0)
        expect(graph.getLead).not.toHaveBeenCalled()
      })

      test("erased between the claim and a new contact's creation: contact, contact-inbox and conversation roll back, the attempt ends handled", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, {
          formId: "8001",
          formName: "Form",
        })
        const newPsid = numericId()
        graph.getLead.mockImplementation(async () => {
          await tombstone(world, "7104")
          return NEW_PSID_LEAD(newPsid)
        })
        const contactsBefore = await contactCount(world)

        await expect(run(world, { leadgen_id: "7104" })).resolves.toHaveLength(
          1,
        )

        expect(await contactCount(world)).toBe(contactsBefore)
        expect(
          await db.query.contactInboxModel.findFirst({
            where: { inboxId: world.inboxId, sourceId: newPsid },
          }),
        ).toBeUndefined()
        expect(await identityRows("7104")).toHaveLength(0)
        const [row] = await leadsOfIdentity("7104")
        expect(row).toMatchObject({ contactId: null })
        expect(row?.legacyDoneAt).toBeTruthy()
        expect(await automationCounter(automationId)).toBe(0)
      })

      test("erased between the claim and the link of an existing contact: no identity, lead unlinked, handled", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, {
          formId: "8001",
          formName: "Form",
        })
        graph.getLead.mockImplementation(async () => {
          await tombstone(world, "7105")
          return leadResponse(world.psid)
        })

        await run(world, { leadgen_id: "7105" })

        expect(await identityRows("7105")).toHaveLength(0)
        const [row] = await leadsOfIdentity("7105")
        expect(row).toMatchObject({ contactId: null })
        expect(row?.legacyDoneAt).toBeTruthy()
        expect(await automationCounter(automationId)).toBe(0)
      })

      test("the unique-race loser links the winning contact through the existing-contact path", async () => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        const racedPsid = numericId()
        graph.getLead.mockResolvedValue(NEW_PSID_LEAD(racedPsid))
        // Two attempts of the same new person at once: one creates, the other either finds the
        // winner or loses the unique race and links the winner; both end with one contact.
        await Promise.all([
          run(world, { leadgen_id: "7106" }),
          run(world, { leadgen_id: "7107" }),
        ])

        const inboxRows = await db.query.contactInboxModel.findMany({
          where: { inboxId: world.inboxId, sourceId: racedPsid },
        })
        expect(inboxRows).toHaveLength(1)
        const winner = inboxRows[0]?.contactId
        expect((await leadsOfIdentity("7106"))[0]?.contactId).toBe(winner)
        expect((await leadsOfIdentity("7107"))[0]?.contactId).toBe(winner)
        expect((await identityRows("7106")).map((r) => r.contactId)).toEqual([
          winner,
        ])
        expect((await identityRows("7107")).map((r) => r.contactId)).toEqual([
          winner,
        ])
      })

      test("a delivery without a stamp is quarantined: no fetch, no contact, one row per identity", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, {
          formId: "8001",
          formName: "Form",
        })
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const { processLeadgen } = await import(
          "../../src/integration/handlers/lead-ads"
        )
        const unstamped = {
          integrationType: "messenger",
          integrationIdentifier: world.pageId,
          leadgenId: "7108",
          formId: "8001",
        }

        await processLeadgen(unstamped, finalAttemptJob)
        await processLeadgen(unstamped, finalAttemptJob)

        const rows = await leadsOfIdentity("7108")
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          state: "quarantined",
          workspaceId: world.workspaceId,
          contactId: null,
        })
        expect(rows[0]?.route).toMatchObject({
          scopeUnstamped: true,
          pageId: world.pageId,
        })
        expect(graph.getLead).not.toHaveBeenCalled()
        expect(await automationCounter(automationId)).toBe(0)
      })

      test.each([
        ["another app", { appId: "other-app" }],
        ["another owner's route", { ownerUserId: "999999999" }],
      ])("a stamp from %s fails without fetching", async (_name, override) => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const { processLeadgen } = await import(
          "../../src/integration/handlers/lead-ads"
        )

        await expect(
          processLeadgen(
            {
              integrationType: "messenger",
              integrationIdentifier: world.pageId,
              leadgenId: "7109",
              formId: "8001",
              receiptScope: {
                ...stampFor(world),
                ...override,
              },
            },
            finalAttemptJob,
          ),
        ).rejects.toThrow("lead_receipt_scope_mismatch")

        expect(graph.getLead).not.toHaveBeenCalled()
        expect(await leadsOfIdentity("7109")).toHaveLength(0)
      })

      test("a stamp from the route of the workspace owner's own app is processed", async () => {
        const world = await buildWorld()
        await seedAutomation(world, { formId: "8001", formName: "Form" })
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        const { processLeadgen } = await import(
          "../../src/integration/handlers/lead-ads"
        )

        await processLeadgen(
          {
            integrationType: "messenger",
            integrationIdentifier: world.pageId,
            leadgenId: "7120",
            formId: "8001",
            receiptScope: stampFor(world, world.ownerUserId),
          },
          finalAttemptJob,
        )

        expect(graph.getLead).toHaveBeenCalled()
        expect(await leadsOfIdentity("7120")).toHaveLength(1)
      })

      test("receipts mode: a stamped delivery becomes a receipt (also with no automation), never processed", async () => {
        const world = await buildWorld()
        const { acceptLeadgenReceipt } = await import(
          "../../src/integration/handlers/lead-ads/receipt"
        )
        graph.getLead.mockResolvedValue(leadResponse(world.psid))
        await setRolloutMode("receipts")
        try {
          // No automation exists for this page: the receipt is still stored.
          const accepted = await acceptLeadgenReceipt(
            stamped(world, {
              integrationType: "messenger",
              integrationIdentifier: world.pageId,
              leadgenId: "7110",
              formId: "8001",
            }),
          )
          expect(accepted).toBe(true)
          // The claim transaction re-reads the mode, so a job that got past the fast path is
          // converted too.
          await seedAutomation(world, { formId: "8001", formName: "Form" })
          await run(world, { leadgen_id: "7111" })
        } finally {
          await setRolloutMode("legacy")
        }

        for (const leadgenId of ["7110", "7111"]) {
          const [row] = await leadsOfIdentity(leadgenId)
          expect(row).toMatchObject({
            state: "received",
            workspaceId: world.workspaceId,
            contactId: null,
            automationId: null,
          })
          expect(row?.route?.receiptScope?.workspaceId).toBe(world.workspaceId)
        }
        expect(graph.getLead).not.toHaveBeenCalled()
      })

      test("legacy mode: the fast path leaves the delivery to the first processor", async () => {
        const world = await buildWorld()
        const { acceptLeadgenReceipt } = await import(
          "../../src/integration/handlers/lead-ads/receipt"
        )

        await expect(
          acceptLeadgenReceipt(
            stamped(world, {
              integrationType: "messenger",
              integrationIdentifier: world.pageId,
              leadgenId: "7112",
              formId: "8001",
            }),
          ),
        ).resolves.toBe(false)
        expect(await leadsOfIdentity("7112")).toHaveLength(0)
      })

      test("the heartbeat renews the claim while the attempt runs, and a supersede or a missing claim stops it", async () => {
        const world = await buildWorld()
        const automationId = await seedAutomation(world, {
          formId: "8001",
          formName: "Form",
        })
        const claim = await facebookLeadAdsLeadService.claim({
          automationId,
          workspaceId: world.workspaceId,
          leadgenId: "7113",
          formId: "8001",
          route: buildLeadRoute({
            integrationType: "messenger",
            integrationIdentifier: world.pageId,
            formId: "8001",
          }),
        })
        if (claim.kind !== "claimed") {
          throw new Error("expected a claim")
        }
        await db.execute(sql`
          UPDATE "FacebookLeadAdsLead" SET "legacyHeartbeatAt" = now() - interval '1 hour'
          WHERE "id" = ${claim.id}::bigint
        `)
        const { startLegacyAttempt, LeadAttemptSupersededError } = await import(
          "../../src/integration/handlers/lead-ads/legacy-attempt"
        )

        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
        const attempt = startLegacyAttempt(claim.id)
        await vi.advanceTimersByTimeAsync(30_000)
        vi.useRealTimers()
        const isRenewed = async () =>
          (
            await db.execute<{ renewed: boolean }>(sql`
              SELECT "legacyHeartbeatAt" > now() - interval '1 minute' AS renewed
              FROM "FacebookLeadAdsLead" WHERE "id" = ${claim.id}::bigint
            `)
          ).rows[0]?.renewed
        await expect.poll(isRenewed, { timeout: 5000 }).toBe(true)

        await attempt.assertCurrent()
        await db.execute(sql`
          UPDATE "FacebookLeadAdsLead" SET "legacySupersededAt" = now()
          WHERE "id" = ${claim.id}::bigint
        `)
        await expect(attempt.assertCurrent()).rejects.toBeInstanceOf(
          LeadAttemptSupersededError,
        )
        await facebookLeadAdsLeadService.release({ id: claim.id })
        await expect(attempt.assertCurrent()).rejects.toBeInstanceOf(
          LeadAttemptSupersededError,
        )
        attempt.stop()
      })
    })
  },
)
