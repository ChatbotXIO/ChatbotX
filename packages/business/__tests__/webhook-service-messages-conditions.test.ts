// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("../src/broadcast/plan-policy.service", () => ({
  broadcastPlanPolicyService: {},
}))

const mocks = vi.hoisted(() => ({
  invalidate: vi.fn().mockResolvedValue(undefined),
  listIdentitiesByIds: vi.fn(),
  resumeWebhook: vi.fn().mockResolvedValue(true),
  disableWebhook: vi.fn().mockResolvedValue(true),
  pauseWebhookUntil: vi.fn().mockResolvedValue(undefined),
  reschedule: vi.fn().mockResolvedValue([]),
  enqueue: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn(),
  audit: vi.fn().mockResolvedValue(undefined),
  db: {
    transaction: (run: (tx: object) => Promise<unknown>) => run({}),
  },
}))

const BATCH = 1000

vi.mock("@chatbotx.io/database/client", () => ({
  db: mocks.db,
  and: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  conditionModel: {},
  webhookModel: {},
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conditionRepository: {},
  disableWebhook: mocks.disableWebhook,
  inboxRepository: { listIdentitiesByIds: mocks.listIdentitiesByIds },
  listWebhooksPaginated: vi.fn(),
  pauseWebhookUntil: mocks.pauseWebhookUntil,
  rescheduleWaitingWebhookDeliveries: mocks.reschedule,
  resumeWebhook: mocks.resumeWebhook,
  webhookColumnsSelection: () => ({}),
  webhookColumnsWithoutSecrets: {},
}))
vi.mock("@chatbotx.io/events", () => ({
  removeWebhookCache: vi.fn(),
  updateWebhookCache: vi.fn(),
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueWebhookDeliveries: mocks.enqueue,
}))
vi.mock("../src/logger", () => ({ logger: { warn: mocks.warn } }))
vi.mock("@chatbotx.io/redis", () => ({ distributedLock: {} }))
vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  createId: vi.fn(),
}))
vi.mock("../src/net/ssrf-guard", () => ({ assertPublicUrl: vi.fn() }))
vi.mock("../src/folder/service", () => ({ folderService: {} }))
vi.mock("../src/trigger/condition-columns", () => ({
  toConditionColumnsShared: vi.fn(),
}))
vi.mock("../src/webhook/message-subscriptions", () => ({
  messageSubscriptionCache: { invalidate: mocks.invalidate },
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.audit,
}))

const { webhookService } = await import("../src/webhook/service")

const WS = "ws-1"

const messagesCondition = (value: unknown) => ({ type: "messages", value })

const allInboxes = (events: string[] = ["received"]) =>
  messagesCondition({ events, inboxScope: "all", inboxIds: [] })

const selectedInboxes = (inboxIds: string[]) =>
  messagesCondition({
    events: ["sent"],
    inboxScope: "selected",
    inboxIds,
  })

const assertValid = (conditions: { type: string; value?: unknown }[]) =>
  webhookService.assertValidMessagesConditions({
    workspaceId: WS,
    conditions,
  })

describe("webhookService.assertValidMessagesConditions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("ignores webhooks without a messages condition and never queries inboxes", async () => {
    await expect(
      assertValid([{ type: "contactCreated" }]),
    ).resolves.toBeUndefined()
    expect(mocks.listIdentitiesByIds).not.toHaveBeenCalled()
  })

  test("rejects a second messages condition", async () => {
    await expect(
      assertValid([allInboxes(), allInboxes(["sent"])]),
    ).rejects.toThrow("only one messages condition")
  })

  test.each([
    [
      "no events",
      messagesCondition({ events: [], inboxScope: "all", inboxIds: [] }),
    ],
    ["duplicate events", allInboxes(["sent", "sent"])],
    ["selected with no ids", selectedInboxes([])],
    [
      "all with ids",
      messagesCondition({
        events: ["sent"],
        inboxScope: "all",
        inboxIds: ["1"],
      }),
    ],
    ["unknown event", allInboxes(["delivered"])],
    ["duplicate inboxes", selectedInboxes(["1", "1"])],
    ["missing scope", messagesCondition({ events: ["sent"], inboxIds: [] })],
  ])("rejects %s", async (_name, condition) => {
    await expect(assertValid([condition])).rejects.toMatchObject({
      field: "conditions",
    })
    expect(mocks.listIdentitiesByIds).not.toHaveBeenCalled()
  })

  test("checks every selected inbox belongs to the workspace in one query", async () => {
    mocks.listIdentitiesByIds.mockResolvedValue([{ id: "1" }, { id: "2" }])
    await expect(
      assertValid([selectedInboxes(["1", "2"])]),
    ).resolves.toBeUndefined()
    expect(mocks.listIdentitiesByIds).toHaveBeenCalledTimes(1)
    expect(mocks.listIdentitiesByIds).toHaveBeenCalledWith({
      workspaceId: WS,
      ids: ["1", "2"],
    })
  })

  test("rejects an inbox of another workspace", async () => {
    mocks.listIdentitiesByIds.mockResolvedValue([{ id: "1" }])
    await expect(assertValid([selectedInboxes(["1", "999"])])).rejects.toThrow(
      "do not belong to this workspace",
    )
  })
})

describe("webhook state changes invalidate the subscription cache", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("resume re-enables a webhook and drops the cached subscriptions", async () => {
    await webhookService.resume({ id: "w1", workspaceId: WS })
    expect(mocks.resumeWebhook).toHaveBeenCalledWith(
      { id: "w1", workspaceId: WS },
      mocks.db,
    )
    expect(mocks.reschedule).toHaveBeenCalledWith(
      { limit: BATCH, webhookId: "w1", workspaceId: WS },
      mocks.db,
    )
    expect(mocks.invalidate).toHaveBeenCalledWith(WS)
  })

  describe("resume waking the waiting rows", () => {
    const batchOf = (size: number) =>
      Array.from({ length: size }, (_, index) => ({
        id: String(index),
        createdAt: new Date(),
        webhookId: "w1",
        workspaceId: WS,
        attemptCount: 1,
      }))

    afterEach(() => {
      vi.useRealTimers()
    })

    test("continues while a batch comes back full and stops on a short one, waking each", async () => {
      const [first, second, third] = [
        batchOf(BATCH),
        batchOf(BATCH),
        batchOf(3),
      ]
      mocks.reschedule
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second)
        .mockResolvedValueOnce(third)

      await webhookService.resume({ id: "w1", workspaceId: WS })

      expect(mocks.reschedule).toHaveBeenCalledTimes(3)
      expect(mocks.enqueue.mock.calls.map(([batch]) => batch)).toEqual([
        first,
        second,
        third,
      ])
    })

    test("stops when the time budget is spent, leaving the rest to their delayed wake-ups", async () => {
      vi.useFakeTimers()
      mocks.reschedule.mockImplementation(() => {
        vi.advanceTimersByTime(3000)
        return Promise.resolve(batchOf(BATCH))
      })

      await webhookService.resume({ id: "w1", workspaceId: WS })

      expect(mocks.reschedule).toHaveBeenCalledTimes(2)
      expect(mocks.invalidate).toHaveBeenCalledWith(WS)
    })

    test("a failed reschedule is logged, resolves the resume, and the cache is invalidated and audited before any wake", async () => {
      const err = new Error("db down")
      mocks.reschedule.mockRejectedValueOnce(err)

      await expect(
        webhookService.resume({ id: "w1", workspaceId: WS }),
      ).resolves.toBeUndefined()

      expect(mocks.warn).toHaveBeenCalledWith(
        { err, webhookId: "w1" },
        expect.any(String),
      )
      expect(mocks.audit).toHaveBeenCalledTimes(1)
      expect(mocks.invalidate).toHaveBeenCalledWith(WS)
      expect(mocks.invalidate.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.reschedule.mock.invocationCallOrder[0],
      )
      expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.reschedule.mock.invocationCallOrder[0],
      )
    })

    test("a failed enqueue is logged with the error and neither fails the resume nor stops the next batch", async () => {
      const err = new Error("redis down")
      mocks.reschedule
        .mockResolvedValueOnce(batchOf(BATCH))
        .mockResolvedValueOnce(batchOf(1))
      mocks.enqueue.mockRejectedValueOnce(err)

      await expect(
        webhookService.resume({ id: "w1", workspaceId: WS }),
      ).resolves.toBeUndefined()

      expect(mocks.enqueue).toHaveBeenCalledTimes(2)
      expect(mocks.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err }),
        expect.any(String),
      )
      expect(mocks.invalidate).toHaveBeenCalledWith(WS)
    })
  })

  test("disable stores the reason and drops the cached subscriptions", async () => {
    await webhookService.disable({ id: "w1", workspaceId: WS, reason: "gone" })
    expect(mocks.disableWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "w1",
        workspaceId: WS,
        disabledReason: "gone",
      }),
    )
    expect(mocks.invalidate).toHaveBeenCalledWith(WS)
  })

  test("resume of an unknown webhook is not found and disable of one is a quiet no-op, both dropping nothing", async () => {
    mocks.resumeWebhook.mockResolvedValueOnce(false)
    mocks.disableWebhook.mockResolvedValueOnce(false)

    await expect(
      webhookService.resume({ id: "nope", workspaceId: WS }),
    ).rejects.toThrow("Webhook not found")
    expect(mocks.reschedule).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    await expect(
      webhookService.disable({ id: "nope", workspaceId: WS, reason: "x" }),
    ).resolves.toBeUndefined()
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  test("a breaker pause keeps the subscription (events keep being recorded)", async () => {
    const pausedUntil = new Date()
    await webhookService.pauseUntil({ id: "w1", workspaceId: WS, pausedUntil })
    expect(mocks.pauseWebhookUntil).toHaveBeenCalledWith({
      id: "w1",
      workspaceId: WS,
      pausedUntil,
    })
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })
})
