import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  decodeRef: vi.fn(),
  findUnscopedWithCandidates: vi.fn(),
  findWorkspace: vi.fn(),
  chatAdd: vi.fn(),
  emit: vi.fn(),
  recordClick: vi.fn(),
  integrationAdd: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  decodeRef: mocks.decodeRef,
  encodeRef: vi.fn(),
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/business/ads-tracking-link", () => ({
  adsTrackingLinkService: { recordClick: mocks.recordClick },
}))
vi.mock("@chatbotx.io/business/leaderboard", () => ({
  leaderboardScoringService: {},
  leaderboardService: {},
}))
vi.mock("@chatbotx.io/business/minigame", () => ({
  isMinigameWithinPlayWindow: vi.fn(),
  minigameService: {},
  minigameContactService: {},
}))
vi.mock("@chatbotx.io/business/poll", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pollService: {
    findUnscopedWithCandidates: mocks.findUnscopedWithCandidates,
  },
  pollVoteService: {},
}))
vi.mock("@chatbotx.io/database/client", () => ({ findOrFail: vi.fn() }))
vi.mock(
  "@chatbotx.io/database/schema",
  () => new Proxy({}, { get: () => ({}), has: () => true }),
)
vi.mock("@chatbotx.io/event-bus", () => ({ emit: mocks.emit }))
vi.mock("@chatbotx.io/events", () => ({
  emitContactReferredANewContact: vi.fn(),
  emitContactReferredExistingContact: vi.fn(),
}))
vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => "channel",
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: { sendFlowMessage: "sendFlowMessage" },
  IntegrationJobAction: { sendFlow: "sendFlow" },
  chatQueue: { add: mocks.chatAdd },
  integrationQueue: { add: mocks.integrationAdd },
}))

const contactInbox = { id: "ci-1", channel: "messenger", inboxId: "inbox-1" }
vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: vi.fn(async () => ({
    conversation: {
      id: "conversation-1",
      workspaceId: "workspace-1",
      contactId: "contact-1",
    },
    contactInbox,
  })),
}))
// `runRef` hands test-link refs to this module; its own dependency chain is
// covered by comment-automation-test-link.test.ts.
vi.mock("../src/integration/handlers/comment-automation/test-link", () => ({
  runCommentAutomationTestRef: vi.fn(),
}))

vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("../src/integration/handlers/utils/contact", () => ({
  saveResultToCustomField: vi.fn(),
}))

const { runRef } = await import("../src/integration/handlers/ref")

describe("runRef - ads tracking link", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.decodeRef.mockReturnValue({
      type: "tracking-link",
      trackingLinkId: "77",
    })
  })

  test("logs the click at the carrying message's time, keyed by the message, and sends no flow", async () => {
    await runRef({
      conversationId: "conversation-1",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      ref: "at_x",
      messageId: "m1",
      occurredAt: "2026-12-24T10:00:00.000Z",
    } as never)

    expect(mocks.recordClick).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: undefined,
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      channel: "messenger",
      trackingLinkId: "77",
      ref: "at_x",
      occurredAt: new Date("2026-12-24T10:00:00.000Z"),
      eventKey: "m1",
    })
    expect(mocks.integrationAdd).not.toHaveBeenCalled()
    expect(mocks.chatAdd).not.toHaveBeenCalled()
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("a referral-only arrival (no message) is keyed by its time", async () => {
    await runRef({
      conversationId: "conversation-1",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      ref: "at_x",
      occurredAt: "2026-12-24T10:00:00.000Z",
    } as never)

    expect(mocks.recordClick).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: String(Date.parse("2026-12-24T10:00:00.000Z")),
      }),
    )
  })
})
