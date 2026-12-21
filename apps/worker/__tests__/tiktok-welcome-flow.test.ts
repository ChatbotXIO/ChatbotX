import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  findWelcomeFlowIdByInbox: vi.fn(),
  findActiveById: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  tiktokIntegrationService: {
    findWelcomeFlowIdByInbox: mocks.findWelcomeFlowIdByInbox,
  },
  flowService: { findActiveById: mocks.findActiveById },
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

const start = (
  overrides: Partial<Parameters<typeof startTiktokWelcomeFlow>[0]> = {},
) =>
  startTiktokWelcomeFlow({
    conversation: { id: "conv1", workspaceId: "w1" } as never,
    message: { id: "m1", contactInboxId: "ci1", createdAt } as never,
    inboxChannel: "tiktok",
    inboxId: "in1",
    isNewContact: true,
    isFromContact: true,
    ...overrides,
  })

describe("startTiktokWelcomeFlow", () => {
  beforeEach(() => {
    mocks.add.mockReset().mockResolvedValue(undefined)
    mocks.findWelcomeFlowIdByInbox.mockReset().mockResolvedValue("f1")
    mocks.findActiveById
      .mockReset()
      .mockResolvedValue({ id: "f1", currentVersionId: "v1" })
    mocks.warn.mockReset()
  })

  test("a new TikTok contact's first message starts the welcome flow once", async () => {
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
  })

  test.each([
    ["an existing contact", { isNewContact: false }],
    ["a message the account itself sent", { isFromContact: false }],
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
