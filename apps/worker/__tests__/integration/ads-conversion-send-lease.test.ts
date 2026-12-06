import { adsConversionService } from "@chatbotx.io/business"
import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  adsConversionEventModel,
  integrationMessengerModel,
} from "@chatbotx.io/database/schema"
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
} from "./support/seed"

/**
 * The Auto send lease against the real handler and the real database: only the
 * provider's HTTP call is faked. Concurrent deliveries make exactly one provider
 * call, and the stale-lease sweep never lets a lease that may have reached Meta be
 * sent again, nor lets the original worker send after the sweep took its lease back.
 */

const mocks = vi.hoisted(() => ({
  sendConversionEvent: vi.fn(),
  enqueueIntegrationJob: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-meta-conversions", async (original) => ({
  ...(await original<
    typeof import("@chatbotx.io/integration-meta-conversions")
  >()),
  sendConversionEvent: mocks.sendConversionEvent,
}))
vi.mock("@chatbotx.io/worker-config", async (original) => {
  const actual = await original<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    enqueueIntegrationJob: mocks.enqueueIntegrationJob,
    integrationQueue: { ...actual.integrationQueue, getJob: async () => null },
  }
})

const { handleSendConversionEvent } = await import(
  "../../src/integration/handlers/ads-conversion/send-conversion-event"
)
const { redriveStalePendingAdsConversionEvents } = await import(
  "@chatbotx.io/business/ads-conversion/pending-redrive"
)

describe.skipIf(!hasThrowawayDatabase())("Auto send lease (database)", () => {
  let workspaceId: string
  let integrationId: string
  let contactInboxId: string

  const seedEvent = async (): Promise<string> => {
    const [row] = await db
      .insert(adsConversionEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationMessengerId: integrationId,
        contactInboxId,
        source: "rule",
        eventType: "lead",
        occurredAt: new Date(),
        sourceEventId: `lease-${numericId()}`,
        capiStatus: "pending",
      })
      .returning({ id: adsConversionEventModel.id })
    return row?.id ?? ""
  }
  const rowOf = async (id: string) =>
    (
      await db
        .select()
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.id, id))
    )[0]
  const age = (id: string) =>
    db.execute(
      sql`UPDATE "AdsConversionEvent" SET "claimedAt" = now() - interval '30 minutes' WHERE id = ${id}`,
    )

  beforeAll(async () => {
    await assertThrowawayDatabase()
    const { workspace } = await seedWorkspace()
    workspaceId = workspace.id
    const channel = await seedMessengerChannel(workspaceId, numericId())
    const [integration] = await db
      .update(integrationMessengerModel)
      // A stored dataset and a fresh scope check: the send needs no call to Meta but the event itself.
      .set({
        datasetId: "ds-lease",
        hasCapiScope: true,
        capiScopeCheckedAt: new Date(),
      })
      .where(eq(integrationMessengerModel.inboxId, channel.inboxId))
      .returning({ id: integrationMessengerModel.id })
    integrationId = integration?.id ?? ""
    const contact = await seedContact({
      workspaceId,
      inboxId: channel.inboxId,
      channel: "messenger",
      sourceId: `psid-${numericId()}`,
    })
    contactInboxId = contact.contactInboxId
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.enqueueIntegrationJob.mockResolvedValue(undefined)
    mocks.sendConversionEvent.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 50)),
    )
  })

  afterAll(async () => {
    await closeDatabase()
  })

  test("concurrent deliveries of one pending event make exactly one provider call and one terminal row", async () => {
    const id = await seedEvent()
    const data = { adsConversionEventId: id, workspaceId }

    await Promise.all(
      Array.from({ length: 8 }, () => handleSendConversionEvent(data)),
    )

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(await rowOf(id)).toMatchObject({
      capiStatus: "sent",
      claimToken: null,
    })
  })

  test("a request that got no answer ends outcomeUnknown and a redelivery sends nothing", async () => {
    const id = await seedEvent()
    const { MetaConversionsException } = await import(
      "@chatbotx.io/integration-meta-conversions"
    )
    mocks.sendConversionEvent.mockRejectedValue(
      new MetaConversionsException(
        { httpStatusCode: 408, message: "timed out" },
        true,
        Object.assign(new Error("Request timed out"), { name: "TimeoutError" }),
      ),
    )
    const data = { adsConversionEventId: id, workspaceId }

    await handleSendConversionEvent(data).catch(() => undefined)
    await handleSendConversionEvent(data).catch(() => undefined)

    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect(await rowOf(id)).toMatchObject({
      capiStatus: "failed",
      capiError: "capi:outcomeUnknown",
    })
  })

  test("the sweep gives back a lease whose request never started and queues it again; the original worker then sends nothing", async () => {
    const id = await seedEvent()
    const lease = { id, workspaceId, claimToken: crypto.randomUUID() }
    // Worker A is between its claim and the stamp of the request start.
    expect(await adsConversionService.claimForSending(lease)).not.toBeNull()
    await age(id)

    const summary = await redriveStalePendingAdsConversionEvents()

    expect(summary.staleReleased).toBe(1)
    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledTimes(1)
    expect(await rowOf(id)).toMatchObject({
      capiStatus: "pending",
      claimToken: null,
    })
    // A wakes up: its stamp is refused, so it sends nothing.
    expect(await adsConversionService.markSendStarted(lease)).toBe(false)
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    // The redelivered job sends it once.
    await handleSendConversionEvent({ adsConversionEventId: id, workspaceId })
    expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
    expect((await rowOf(id))?.capiStatus).toBe("sent")
  })

  test("the sweep ends a lease whose request had started as outcomeUnknown: no provider call, no new job", async () => {
    const id = await seedEvent()
    const lease = { id, workspaceId, claimToken: crypto.randomUUID() }
    await adsConversionService.claimForSending(lease)
    await adsConversionService.markSendStarted(lease)
    await age(id)

    const summary = await redriveStalePendingAdsConversionEvents()

    expect(summary.staleEnded).toBe(1)
    expect(await rowOf(id)).toMatchObject({
      capiStatus: "failed",
      capiError: "capi:outcomeUnknown",
      claimToken: null,
    })
    expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })
})
