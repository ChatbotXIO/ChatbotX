import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  findWelcomeFlowIdByInbox: vi.fn(),
  findActiveById: vi.fn(),
  exists: vi.fn(),
  put: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  tiktokIntegrationService: {
    findWelcomeFlowIdByInbox: mocks.findWelcomeFlowIdByInbox,
  },
  flowService: { findActiveById: mocks.findActiveById },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { exists: mocks.exists, put: mocks.put },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mocks.add },
}))
vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => "channel",
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: mocks.warn } }))

const { startTiktokWelcomeFlow } = await import(
  "../src/integration/handlers/tiktok-welcome-flow"
)

const createdAt = new Date("2026-12-19T00:00:00Z")

type Props = Parameters<typeof startTiktokWelcomeFlow>[0]

const start = (
  overrides: {
    conversation?: Partial<Props["conversation"]>
    inboxChannel?: string
  } = {},
) =>
  startTiktokWelcomeFlow({
    conversation: {
      id: "conv1",
      workspaceId: "w1",
      sourceId: null,
      firstCustomerMessageAt: null,
      ...overrides.conversation,
    },
    message: { id: "m1", contactInboxId: "ci1", createdAt },
    inboxChannel: overrides.inboxChannel ?? "tiktok",
    inboxId: "in1",
  })

describe("startTiktokWelcomeFlow", () => {
  beforeEach(() => {
    mocks.add.mockReset().mockResolvedValue(undefined)
    mocks.findWelcomeFlowIdByInbox.mockReset().mockResolvedValue("f1")
    mocks.findActiveById
      .mockReset()
      .mockResolvedValue({ id: "f1", currentVersionId: "v1" })
    mocks.exists.mockReset().mockResolvedValue(false)
    mocks.put.mockReset().mockResolvedValue(undefined)
    mocks.warn.mockReset()
  })

  test("the contact's first direct message starts the welcome flow, then marks it sent", async () => {
    await expect(start()).resolves.toBe(true)

    expect(mocks.findWelcomeFlowIdByInbox).toHaveBeenCalledWith({
      workspaceId: "w1",
      inboxId: "in1",
    })
    expect(mocks.add).toHaveBeenCalledWith(
      "sendFlow",
      {
        type: "sendFlow",
        data: {
          conversationId: "conv1",
          contactInboxId: "ci1",
          flowId: "f1",
          triggerMessageId: "m1",
          triggerMessageCreatedAt: createdAt,
          startedByContactMessage: true,
          origin: "channel",
        },
      },
      { jobId: "tiktok-welcome-ci1" },
    )
    expect(mocks.put).toHaveBeenCalledWith(
      "tiktok:welcome-sent:ci1",
      true,
      expect.any(Number),
    )
    expect(mocks.add.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.put.mock.invocationCallOrder[0],
    )
  })

  test("a redelivery of the first message (marker = its own time) still counts as first", async () => {
    await expect(
      start({ conversation: { firstCustomerMessageAt: createdAt } }),
    ).resolves.toBe(true)
    expect(mocks.add).toHaveBeenCalledOnce()
  })

  test("a redelivery after a successful enqueue does not send it again", async () => {
    mocks.exists.mockResolvedValue(true)

    await expect(start()).resolves.toBe(true)
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a failed enqueue leaves no marker, so the retry enqueues again", async () => {
    mocks.add.mockRejectedValueOnce(new Error("redis down"))

    await expect(start()).rejects.toThrow("redis down")
    expect(mocks.put).not.toHaveBeenCalled()

    await expect(start()).resolves.toBe(true)
    expect(mocks.add).toHaveBeenCalledTimes(2)
    expect(mocks.put).toHaveBeenCalledOnce()
  })

  test.each([
    [
      "a later message (an earlier contact message exists)",
      {
        conversation: {
          firstCustomerMessageAt: new Date("2026-12-18T00:00:00Z"),
        },
      },
    ],
    ["a comment conversation", { conversation: { sourceId: "video:1" } }],
    ["another channel", { inboxChannel: "messenger" }],
  ])("%s does not start it", async (_label, overrides) => {
    await expect(start(overrides)).resolves.toBe(false)
    expect(mocks.findWelcomeFlowIdByInbox).not.toHaveBeenCalled()
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("no welcome flow set falls back to normal routing", async () => {
    mocks.findWelcomeFlowIdByInbox.mockResolvedValue(null)

    await expect(start()).resolves.toBe(false)
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("an unpublished or inactive flow falls back to normal routing", async () => {
    mocks.findActiveById.mockResolvedValue(undefined)

    await expect(start()).resolves.toBe(false)
    expect(mocks.add).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalled()
  })
})
