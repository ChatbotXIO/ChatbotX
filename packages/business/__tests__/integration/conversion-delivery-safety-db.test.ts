// @vitest-environment node

/**
 * The delivery-safety services against a real database, with real concurrency:
 * replay keys that outlive the pruned working row (offline API, import namespace,
 * resend), the queued Meta CAPI lease (one provider call, outcomeUnknown, the
 * stale sweep) and the stat days a time zone change re-marks. Committed fixtures,
 * removed in `afterAll` (workspace deletion cascades).
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied; run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  conversionEventRepository,
  conversionOrderOccurrenceRepository,
  type MetaCapiEventCreateValues,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import {
  conversionIdempotencyKeyModel,
  conversionOrderOccurrenceModel,
  conversionStatDirtyModel,
  integrationMessengerModel,
  metaCapiEventModel,
  orderModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { sql } from "drizzle-orm"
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
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

const mocks = vi.hoisted(() => ({
  enqueueSend: vi.fn(),
  enqueueSendBulk: vi.fn(),
  isSendJobLive: vi.fn(),
  sendConversionEvent: vi.fn(),
}))
vi.mock("../../src/meta-conversions/send-queue", () => ({
  enqueueSend: mocks.enqueueSend,
  enqueueSendBulk: mocks.enqueueSendBulk,
  isSendJobLive: mocks.isSendJobLive,
}))
vi.mock("@chatbotx.io/integration-meta-conversions", async (original) => ({
  ...(await original<
    typeof import("@chatbotx.io/integration-meta-conversions")
  >()),
  sendConversionEvent: mocks.sendConversionEvent,
}))
// A real workspace update dispatches an audit record; the recorder is not registered here.
vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("../../src/meta-conversions/service", async (original) => ({
  ...(await original<typeof import("../../src/meta-conversions/service")>()),
  resolveCapiAccessTokenForChannel: vi.fn(async () => ({
    accessToken: "token",
    source: "manual",
  })),
}))

const { sendOfflineEvents } = await import(
  "../../src/meta-conversions/offline-event"
)
const { resendMetaCapiEvent, retryMetaCapiEvent } = await import(
  "../../src/meta-conversions/retry"
)
const { deliverClaimedMetaCapiEvent } = await import(
  "../../src/meta-conversions/delivery"
)
const { metaConversionsService } = await import(
  "../../src/meta-conversions/service"
)
const { sweepStrandedMetaCapiEvents } = await import(
  "../../src/meta-conversions/housekeeping"
)
const { metaCapiTerminalTransition } = await import(
  "../../src/conversions/terminal-transition"
)
const { MetaConversionsException } = await import(
  "@chatbotx.io/integration-meta-conversions"
)
const { workspaceService } = await import("../../src/workspace/service")
const { storeEventRows } = await import("../../src/meta-conversions/bulk-store")
const { listMetaDestinations } = await import(
  "../../src/meta-conversions/destination"
)

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("conversion delivery safety (database)", () => {
  let ownerId: string
  let workspaceId: string
  let inboxId: string
  let integrationId: string
  let pageId: string
  const destinationKey = () => `meta:messenger:${inboxId}`

  const rows = () =>
    db
      .select()
      .from(metaCapiEventModel)
      .where(eq(metaCapiEventModel.workspaceId, workspaceId))
  const rowOf = async (id: string) =>
    (
      await db
        .select()
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.id, id))
    )[0]
  const sale = (over: object = {}) => ({
    event: "purchase" as const,
    customer: { email: "ana@example.com" },
    value: "19.90",
    currency: "USD",
    eventId: `sale-${Math.random()}`,
    ...over,
  })
  const send = (events: object[], extra: object = {}) =>
    sendOfflineEvents({
      workspaceId,
      destinationKey: destinationKey(),
      events,
      ...extra,
    } as never)
  /** What the working-table prune leaves behind: no row, the key still in the ledger. */
  const prune = async (id: string) => {
    await db.delete(metaCapiEventModel).where(eq(metaCapiEventModel.id, id))
  }
  const claim = async (id: string, attempt = 0) => {
    const lease = { id, workspaceId, claimToken: crypto.randomUUID() }
    const event = await metaConversionsService.claimForSending({
      ...lease,
      attempt,
    })
    return event && { event, lease }
  }

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    ownerId = await seedOwner(db, `delivery-safety-${suffix}@example.test`)
    workspaceId = await seedWorkspace(db, {
      name: "delivery-safety",
      ownerId,
      timezone: "UTC",
    })
    inboxId = await seedInbox(db, {
      name: "delivery-safety",
      channel: "messenger",
      sourceId: `delivery-safety-${suffix}`,
      workspaceId,
    })
    pageId = `page-${suffix}`
    integrationId = await seedMessengerIntegration(db, {
      pageId,
      name: "delivery-safety",
      workspaceId,
      inboxId,
      datasetId: "ds-1",
      hasCapiScope: true,
    })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.enqueueSend.mockResolvedValue(undefined)
    mocks.enqueueSendBulk.mockResolvedValue(undefined)
    mocks.isSendJobLive.mockResolvedValue(false)
    mocks.sendConversionEvent.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  describe("replay keys outlive the pruned working row", () => {
    test("the same sale sent after its row was pruned is a replay with the original id: no new row, no send", async () => {
      const event = sale({ eventId: "pruned-1" })
      const first = await send([event])
      const id = first.results[0]?.id?.replace("mc_", "") ?? ""
      await prune(id)
      mocks.enqueueSendBulk.mockClear()

      const replay = await send([event])

      expect(replay.results[0]).toMatchObject({
        status: "replayed",
        id: `mc_${id}`,
      })
      expect(
        (await rows()).filter((r) => r.sourceKey.endsWith(":pruned-1")),
      ).toHaveLength(0)
      expect(mocks.enqueueSendBulk).not.toHaveBeenCalled()
    })

    test("the same key with other content after the prune is a conflict, not a new conversion", async () => {
      const first = await send([sale({ eventId: "pruned-2" })])
      await prune(first.results[0]?.id?.replace("mc_", "") ?? "")

      const changed = await send([
        sale({ eventId: "pruned-2", value: "25.00" }),
      ])

      expect(changed.results[0]).toMatchObject({
        status: "rejected",
        error: { code: "idempotencyConflict" },
      })
      expect(
        (await rows()).filter((r) => r.sourceKey.endsWith(":pruned-2")),
      ).toHaveLength(0)
    })

    test("concurrent replays after the prune create nothing", async () => {
      const event = sale({ eventId: "pruned-3" })
      const first = await send([event])
      await prune(first.results[0]?.id?.replace("mc_", "") ?? "")

      const replays = await Promise.all(
        Array.from({ length: 6 }, () => send([event])),
      )

      expect(replays.every((r) => r.results[0]?.status === "replayed")).toBe(
        true,
      )
      expect(
        (await rows()).filter((r) => r.sourceKey.endsWith(":pruned-3")),
      ).toHaveLength(0)
    })

    test("a genuinely different sale is still created and sent", async () => {
      const result = await send([sale({ eventId: "pruned-4" })])

      expect(result.results[0]?.status).toBe("created")
      expect(mocks.enqueueSendBulk).toHaveBeenCalledTimes(1)
    })

    test("the key follows the Page: the channel deleted and connected again (a new integration row) still replays", async () => {
      const event = sale({ eventId: "reconnect-1" })
      const first = await send([event])
      await prune(first.results[0]?.id?.replace("mc_", "") ?? "")
      // Deleted and connected again: the same Page, a new integration row.
      await db
        .delete(integrationMessengerModel)
        .where(eq(integrationMessengerModel.id, integrationId))
      const [reconnected] = await db
        .insert(integrationMessengerModel)
        .values({
          auth: {},
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
          pageId,
          name: "delivery-safety",
          workspaceId,
          inboxId,
          datasetId: "ds-1",
          hasCapiScope: true,
        })
        .returning({ id: integrationMessengerModel.id })
      integrationId = reconnected?.id ?? ""

      const again = await send([event])

      expect(again.results[0]).toMatchObject({ status: "replayed" })
    })

    test("a replay with a resend idempotencyKey returns the first copy, also after the copy's row was pruned", async () => {
      const created = await send([sale({ eventId: "resend-src" })])
      const originalId = created.results[0]?.id ?? ""
      await db
        .update(metaCapiEventModel)
        .set({ capiStatus: "sent", capiSentAt: new Date() })
        .where(eq(metaCapiEventModel.id, originalId.replace("mc_", "")))

      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          resendMetaCapiEvent({
            workspaceId,
            id: originalId,
            idempotencyKey: "op-1",
          }),
        ),
      )

      expect(new Set(results.map((r) => r.id)).size).toBe(1)
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1)
      expect(mocks.enqueueSend).toHaveBeenCalledTimes(1)
      const another = await resendMetaCapiEvent({
        workspaceId,
        id: originalId,
        idempotencyKey: "op-2",
      })
      expect(another.id).not.toBe(results[0]?.id)

      // End the copy (history row written), then prune it: the key still answers.
      const copyId = (results[0]?.id ?? "").replace("mc_", "")
      const lease = await claim(copyId)
      await metaCapiTerminalTransition({
        ...(lease?.lease ?? { id: copyId, workspaceId, claimToken: "x" }),
        to: "sent",
        capiSentAt: new Date(),
      })
      await prune(copyId)
      mocks.enqueueSend.mockClear()
      const replay = await resendMetaCapiEvent({
        workspaceId,
        id: originalId,
        idempotencyKey: "op-1",
      })
      expect(replay).toMatchObject({
        id: `mc_${copyId}`,
        duplicate: true,
        status: "sent",
      })
      expect(mocks.enqueueSend).not.toHaveBeenCalled()
      expect(
        await conversionEventRepository.findByOrigin({
          workspaceId,
          originStore: "metaCapi",
          originId: copyId,
        }),
      ).not.toBeNull()
    })
  })

  describe("the queued Meta CAPI lease", () => {
    const seedPending = async () => {
      const result = await send([sale({ eventId: `lease-${Math.random()}` })])
      return (result.results[0]?.id ?? "").replace("mc_", "")
    }
    const deliver = (
      lease: { id: string; workspaceId: string; claimToken: string },
      event: never,
    ) =>
      deliverClaimedMetaCapiEvent({
        event,
        lease,
        mode: "queued",
        refreshScopeCache: async (_channel, integration) => integration,
      })

    test("concurrent deliveries of one event: one claim, one provider call", async () => {
      const id = await seedPending()

      const outcomes = await Promise.all(
        Array.from({ length: 6 }, () => claim(id)),
      )
      const winners = outcomes.filter((o) => o !== null)
      await Promise.all(winners.map((w) => deliver(w.lease, w.event as never)))

      expect(winners).toHaveLength(1)
      expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
      expect((await rowOf(id))?.capiStatus).toBe("sent")
    })

    test("a request that got no answer ends outcomeUnknown, is never retried, and only an explicit resend sends again", async () => {
      const id = await seedPending()
      mocks.sendConversionEvent.mockRejectedValue(
        new MetaConversionsException(
          { httpStatusCode: 408, message: "timed out" },
          true,
          new Error("Request timed out"),
        ),
      )
      const won = await claim(id)

      await deliver(won?.lease as never, won?.event as never)

      expect(await rowOf(id)).toMatchObject({
        capiStatus: "failed",
        capiError: "capi:outcomeUnknown",
      })
      expect(mocks.sendConversionEvent).toHaveBeenCalledTimes(1)
      await expect(
        retryMetaCapiEvent({ workspaceId, id: `mc_${id}` }),
      ).rejects.toMatchObject({ code: "notRetryable" })
      mocks.sendConversionEvent.mockResolvedValue(undefined)
      const resent = await resendMetaCapiEvent({ workspaceId, id: `mc_${id}` })
      expect(resent.duplicate).toBe(false)
    })

    test("a crash before the request is redriven; a crash after the request started ends outcomeUnknown and is not sent again", async () => {
      const unstartedId = await seedPending()
      const startedId = await seedPending()
      const unstarted = await claim(unstartedId)
      const started = await claim(startedId)
      await metaConversionsService.markSendStarted(started?.lease as never)
      await db.execute(
        sql`UPDATE "MetaCapiEvent" SET "claimedAt" = now() - interval '30 minutes' WHERE id IN (${unstartedId}, ${startedId})`,
      )
      mocks.enqueueSend.mockClear()

      await sweepStrandedMetaCapiEvents(new Date())

      expect(unstarted).not.toBeNull()
      const redriven = await rowOf(unstartedId)
      expect(redriven).toMatchObject({
        capiStatus: "pending",
        claimToken: null,
      })
      expect(redriven?.attempt).toBeGreaterThan(0)
      expect(mocks.enqueueSend).toHaveBeenCalledWith(
        expect.objectContaining({ id: unstartedId }),
        redriven?.attempt,
      )
      expect(await rowOf(startedId)).toMatchObject({
        capiStatus: "failed",
        capiError: "capi:outcomeUnknown",
      })
      expect(mocks.sendConversionEvent).not.toHaveBeenCalled()
    })
  })

  describe("a time zone change", () => {
    const dirtyDays = async () =>
      (
        await db
          .select()
          .from(conversionStatDirtyModel)
          .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))
      ).map((row) => row.localDate)

    test("re-marks every day of the raw history, once; the same zone marks nothing", async () => {
      await db
        .delete(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))

      await workspaceService.update({
        id: workspaceId,
        data: { timezone: "Asia/Tokyo" },
      })
      const days = await dirtyDays()

      expect(days.length).toBeGreaterThan(390)
      expect(days).toContain(new Date().toISOString().slice(0, 10))
      await db
        .delete(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))
      await workspaceService.update({
        id: workspaceId,
        data: { timezone: "Asia/Tokyo" },
      })
      expect(await dirtyDays()).toHaveLength(0)
    })

    test("concurrent changes A to B and B to A take turns: whichever zone wins, a zone that changed leaves its days marked", async () => {
      await workspaceService.update({
        id: workspaceId,
        data: { timezone: "UTC" },
      })
      await db
        .delete(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))

      await Promise.all([
        workspaceService.update({
          id: workspaceId,
          data: { timezone: "Asia/Tokyo" },
        }),
        workspaceService.update({
          id: workspaceId,
          data: { timezone: "Europe/Paris" },
        }),
      ])

      const [workspace] = await db
        .select({ timezone: workspaceModel.timezone })
        .from(workspaceModel)
        .where(eq(workspaceModel.id, workspaceId))
      expect(["Asia/Tokyo", "Europe/Paris"]).toContain(workspace?.timezone)
      expect((await dirtyDays()).length).toBeGreaterThan(390)
      // Settle on Tokyo for the next test.
      await workspaceService.update({
        id: workspaceId,
        data: { timezone: "Asia/Tokyo" },
      })
    })

    test("a change inside a caller's transaction that rolls back leaves no marker and keeps the zone", async () => {
      await db
        .delete(conversionStatDirtyModel)
        .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))

      await db
        .transaction(async (tx) => {
          await workspaceService.update({
            id: workspaceId,
            data: { timezone: "Europe/Paris" },
            tx,
          })
          throw new Error("rollback")
        })
        .catch(() => undefined)

      expect(await dirtyDays()).toHaveLength(0)
      const [workspace] = await db
        .select({ timezone: workspaceModel.timezone })
        .from(workspaceModel)
        .where(eq(workspaceModel.id, workspaceId))
      expect(workspace?.timezone).toBe("Asia/Tokyo")
    })
  })
  describe("a resend that loses the order key to a concurrent send", () => {
    const pollEveryMs = 25
    const pollLimitMs = 10_000
    const waitUntil = async (condition: () => Promise<boolean>) => {
      const deadline = Date.now() + pollLimitMs
      while (!(await condition())) {
        if (Date.now() > deadline) {
          throw new Error("waitUntil timed out")
        }
        await new Promise((resolve) => setTimeout(resolve, pollEveryMs))
      }
    }
    const lockWaiters = async () => {
      const [result] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(sql`pg_stat_activity`)
        .where(sql`datname = current_database() AND wait_event_type = 'Lock'`)
      return result?.n ?? 0
    }
    const setDedup = (orderEventDedup: "oncePerOrder" | "perSource") =>
      db
        .update(workspaceModel)
        .set({ orderEventDedup })
        .where(eq(workspaceModel.id, workspaceId))
    const eventValues = (
      orderId: string,
      sourceKey: string,
      over: Partial<MetaCapiEventCreateValues> = {},
    ): MetaCapiEventCreateValues => ({
      workspaceId,
      channel: "messenger",
      integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed-email"] },
      value: "19.90",
      currency: "USD",
      source: "offline",
      sourceKey,
      storeOrderId: orderId,
      requestHash: "v2:hash-1",
      occurredAt: new Date(),
      capiStatus: "pending",
      ...over,
    })

    test("is refused orderEventSentAgain naming the holder: no copy, no replay key, no job, the ledger unchanged", async () => {
      const [order] = await db
        .insert(orderModel)
        .values({
          workspaceId,
          number: 1,
          source: "manual",
          currency: "USD",
          subtotal: 0,
          discountTotal: 0,
          shippingTotal: 0,
          serviceFeeTotal: 0,
          taxTotal: 0,
          total: 0,
        })
        .returning({ id: orderModel.id })
      const orderId = order?.id ?? ""
      // Under perSource the original takes no ledger row; the workspace then
      // switches to oncePerOrder, so a failed event of the order holds no key.
      await setDedup("perSource")
      const original = await metaCapiEventRepository.insertIgnoreDuplicate(
        eventValues(orderId, "ext:order-race:original", {
          capiStatus: "failed",
          capiError: "capi:rejected",
        }),
      )
      await setDedup("oncePerOrder")
      const originalId = original?.id ?? ""
      const keyRows = () =>
        db
          .select()
          .from(conversionOrderOccurrenceModel)
          .where(eq(conversionOrderOccurrenceModel.orderId, orderId))
      expect(await keyRows()).toHaveLength(0)

      // A normal send of the same occurrence (the path a manual / offline / rule send
      // takes: storeEventRows -> admit) is held open right after it reserved the key.
      const realAdmit = conversionOrderOccurrenceRepository.admit
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let markReserved: () => void = () => undefined
      const reserved = new Promise<void>((resolve) => {
        markReserved = resolve
      })
      const admitSpy = vi
        .spyOn(conversionOrderOccurrenceRepository, "admit")
        .mockImplementationOnce(async (claims, tx) => {
          const refused = await realAdmit.call(
            conversionOrderOccurrenceRepository,
            claims,
            tx,
          )
          markReserved()
          await gate
          return refused
        })
      try {
        const [destination] = await listMetaDestinations(workspaceId)
        if (!destination) {
          throw new Error("the fixture has no destination")
        }
        const sending = storeEventRows({
          workspaceId,
          destination,
          rows: [
            {
              sourceKey: "ext:order-race:holder",
              hashes: { current: "v2:hash-2", byVersion: { v2: "v2:hash-2" } },
              reserveKey: false,
              toValues: (datasetId) =>
                eventValues(orderId, "ext:order-race:holder", { datasetId }),
            },
          ],
        })
        await reserved

        const waitersBefore = await lockWaiters()
        const resendState = { settled: false }
        const resend = resendMetaCapiEvent({
          workspaceId,
          id: `mc_${originalId}`,
          idempotencyKey: "k1",
        })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          )
          .finally(() => {
            resendState.settled = true
          })
        // The resend finds no holder (the sender's reserve is uncommitted and invisible),
        // inserts its copy and blocks on the key's unique index until the sender commits.
        await waitUntil(
          async () =>
            resendState.settled || (await lockWaiters()) > waitersBefore,
        )
        release()
        const [sent] = await sending
        const outcome = await resend

        const holderId = sent?.status === "created" ? sent.row?.id : undefined
        expect(holderId).toBeDefined()
        expect("error" in outcome).toBe(true)
        expect(outcome).toMatchObject({
          error: {
            code: "notRetryable",
            data: { reason: "orderEventSentAgain" },
            message: expect.stringContaining(`mc_${holderId}`),
          },
        })
        const copies = (await rows()).filter(
          (r) => r.resendOfEventId === originalId,
        )
        expect(copies).toHaveLength(0)
        const replayKeys = await db
          .select()
          .from(conversionIdempotencyKeyModel)
          .where(eq(conversionIdempotencyKeyModel.workspaceId, workspaceId))
        expect(
          replayKeys.filter((k) =>
            k.sourceKey.startsWith(`resend:${originalId}:`),
          ),
        ).toHaveLength(0)
        expect(mocks.enqueueSend).not.toHaveBeenCalled()
        expect(await keyRows()).toEqual([
          expect.objectContaining({
            originStore: "metaCapi",
            originId: holderId,
          }),
        ])
        expect((await rowOf(originalId))?.capiStatus).toBe("failed")
      } finally {
        release()
        admitSpy.mockRestore()
      }
    })
  })

  describe("a retry of a failed event that holds no order key", () => {
    const pollEveryMs = 25
    const pollLimitMs = 10_000
    const waitUntil = async (condition: () => Promise<boolean>) => {
      const deadline = Date.now() + pollLimitMs
      while (!(await condition())) {
        if (Date.now() > deadline) {
          throw new Error("waitUntil timed out")
        }
        await new Promise((resolve) => setTimeout(resolve, pollEveryMs))
      }
    }
    const lockWaiters = async () => {
      const [result] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(sql`pg_stat_activity`)
        .where(sql`datname = current_database() AND wait_event_type = 'Lock'`)
      return result?.n ?? 0
    }
    const setDedup = (orderEventDedup: "oncePerOrder" | "perSource") =>
      db
        .update(workspaceModel)
        .set({ orderEventDedup })
        .where(eq(workspaceModel.id, workspaceId))
    const eventValues = (
      orderId: string,
      sourceKey: string,
      over: Partial<MetaCapiEventCreateValues> = {},
    ): MetaCapiEventCreateValues => ({
      workspaceId,
      channel: "messenger",
      integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed-email"] },
      value: "19.90",
      currency: "USD",
      source: "offline",
      sourceKey,
      storeOrderId: orderId,
      requestHash: "v2:hash-1",
      occurredAt: new Date(),
      capiStatus: "pending",
      ...over,
    })
    const insertOrder = async (number: number) => {
      const [order] = await db
        .insert(orderModel)
        .values({
          workspaceId,
          number,
          source: "manual",
          currency: "USD",
          subtotal: 0,
          discountTotal: 0,
          shippingTotal: 0,
          serviceFeeTotal: 0,
          taxTotal: 0,
          total: 0,
        })
        .returning({ id: orderModel.id })
      return order?.id ?? ""
    }
    /** A failed event made under perSource (no ledger row), the workspace then switched to oncePerOrder. */
    const seedUnledgeredFailure = async (number: number) => {
      const orderId = await insertOrder(number)
      await setDedup("perSource")
      const original = await metaCapiEventRepository.insertIgnoreDuplicate(
        eventValues(orderId, `ext:order-${number}:original`, {
          capiStatus: "failed",
          capiError: "capi:rejected",
        }),
      )
      await setDedup("oncePerOrder")
      return { orderId, originalId: original?.id ?? "" }
    }
    /** The ordinary send path (manual / offline / rule): storeEventRows -> admit. */
    const ordinarySend = async (orderId: string, sourceKey: string) => {
      const [destination] = await listMetaDestinations(workspaceId)
      if (!destination) {
        throw new Error("the fixture has no destination")
      }
      const [outcome] = await storeEventRows({
        workspaceId,
        destination,
        rows: [
          {
            sourceKey,
            hashes: { current: "v2:hash-2", byVersion: { v2: "v2:hash-2" } },
            reserveKey: false,
            toValues: (datasetId) =>
              eventValues(orderId, sourceKey, { datasetId }),
          },
        ],
      })
      return outcome
    }
    const keyRows = (orderId: string) =>
      db
        .select()
        .from(conversionOrderOccurrenceModel)
        .where(eq(conversionOrderOccurrenceModel.orderId, orderId))
    const pendingOf = async (orderId: string) =>
      (await rows()).filter(
        (r) => r.storeOrderId === orderId && r.capiStatus === "pending",
      )
    /** A hook that parks the first call of a repository method after it ran, until released. */
    const parkAfter = () => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let markReached: () => void = () => undefined
      const reached = new Promise<void>((resolve) => {
        markReached = resolve
      })
      return { gate, release, reached, markReached }
    }

    test("a later ordinary send of the order is refused: the retried original is the one ledger holder", async () => {
      const { orderId, originalId } = await seedUnledgeredFailure(2)
      expect(await keyRows(orderId)).toHaveLength(0)

      const retried = await retryMetaCapiEvent({
        workspaceId,
        id: `mc_${originalId}`,
      })
      const outcome = await ordinarySend(orderId, "ext:order-2:second")

      expect(retried).toMatchObject({ status: "pending", enqueued: true })
      expect(outcome).toMatchObject({
        status: "alreadySent",
        alreadySent: { eventId: `mc_${originalId}` },
      })
      expect(await keyRows(orderId)).toEqual([
        expect.objectContaining({
          originStore: "metaCapi",
          originId: originalId,
        }),
      ])
      expect((await rowOf(originalId))?.capiStatus).toBe("pending")
      expect(
        (await rows()).filter((r) => r.sourceKey === "ext:order-2:second"),
      ).toHaveLength(0)
      expect((await pendingOf(orderId)).map((r) => r.id)).toEqual([originalId])
    })

    test("a retry that has reserved the key but not committed wins: the racing ordinary send is refused, only the original is pending", async () => {
      const { orderId, originalId } = await seedUnledgeredFailure(3)
      const parked = parkAfter()
      const realReserve = conversionOrderOccurrenceRepository.reserve
      const reserveSpy = vi
        .spyOn(conversionOrderOccurrenceRepository, "reserve")
        .mockImplementationOnce(async (claims, tx) => {
          const result = await realReserve.call(
            conversionOrderOccurrenceRepository,
            claims,
            tx,
          )
          parked.markReached()
          await parked.gate
          return result
        })
      try {
        const retrying = retryMetaCapiEvent({
          workspaceId,
          id: `mc_${originalId}`,
        })
        await parked.reached

        const waitersBefore = await lockWaiters()
        const sendState = { settled: false }
        const sending = ordinarySend(orderId, "ext:order-3:second").finally(
          () => {
            sendState.settled = true
          },
        )
        // The sender cannot see the retry's uncommitted key: it blocks on the key's
        // unique index until the retry commits.
        await waitUntil(
          async () =>
            sendState.settled || (await lockWaiters()) > waitersBefore,
        )
        parked.release()
        const [retried, outcome] = await Promise.all([retrying, sending])

        expect(retried).toMatchObject({ status: "pending" })
        expect(outcome).toMatchObject({
          status: "alreadySent",
          alreadySent: { eventId: `mc_${originalId}` },
        })
        expect(await keyRows(orderId)).toEqual([
          expect.objectContaining({ originId: originalId }),
        ])
        expect((await pendingOf(orderId)).map((r) => r.id)).toEqual([
          originalId,
        ])
        expect(
          (await rows()).filter((r) => r.sourceKey === "ext:order-3:second"),
        ).toHaveLength(0)
      } finally {
        parked.release()
        reserveSpy.mockRestore()
      }
    })

    test("an ordinary send that reserved the key first wins: the racing retry is refused orderEventSentAgain, the original stays failed", async () => {
      const { orderId, originalId } = await seedUnledgeredFailure(4)
      const parked = parkAfter()
      const realAdmit = conversionOrderOccurrenceRepository.admit
      const admitSpy = vi
        .spyOn(conversionOrderOccurrenceRepository, "admit")
        .mockImplementationOnce(async (claims, tx) => {
          const refused = await realAdmit.call(
            conversionOrderOccurrenceRepository,
            claims,
            tx,
          )
          parked.markReached()
          await parked.gate
          return refused
        })
      try {
        const sending = ordinarySend(orderId, "ext:order-4:holder")
        await parked.reached

        const waitersBefore = await lockWaiters()
        const retryState = { settled: false }
        const retrying = retryMetaCapiEvent({
          workspaceId,
          id: `mc_${originalId}`,
        })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          )
          .finally(() => {
            retryState.settled = true
          })
        await waitUntil(
          async () =>
            retryState.settled || (await lockWaiters()) > waitersBefore,
        )
        parked.release()
        const outcome = await sending
        const retried = await retrying

        const holderId =
          outcome?.status === "created" ? outcome.row?.id : undefined
        expect(holderId).toBeDefined()
        expect(retried).toMatchObject({
          error: {
            code: "notRetryable",
            data: { reason: "orderEventSentAgain" },
            message: expect.stringContaining(`mc_${holderId}`),
          },
        })
        expect(await keyRows(orderId)).toEqual([
          expect.objectContaining({ originId: holderId }),
        ])
        expect((await rowOf(originalId))?.capiStatus).toBe("failed")
        expect((await pendingOf(orderId)).map((r) => r.id)).toEqual([holderId])
      } finally {
        parked.release()
        admitSpy.mockRestore()
      }
    })
  })
})
