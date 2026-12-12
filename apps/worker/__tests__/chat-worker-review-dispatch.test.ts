// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

// Same worker harness as chat-worker-quota-gate.test.ts, but the eleven
// handlers are the real ones: a review conversation must stop at each of them
// when the job arrives through the worker's dispatch.
const mocks = vi.hoisted(() => ({
  processJob: undefined as undefined | ((job: unknown) => Promise<void>),
  runChannelHandler: vi.fn(),
  replyByOutboundAutomatedResponse: vi.fn(),
  emit: vi.fn(),
  warn: vi.fn(),
  findWithAttachments: vi.fn(),
  findByIdWithContactUnscoped: vi.fn(),
  skipIfBroadcastNotSendable: vi.fn(),
}))

vi.mock("@chatbotx.io/automated-response", () => ({
  replyByOutboundAutomatedResponse: mocks.replyByOutboundAutomatedResponse,
}))
vi.mock("@chatbotx.io/event-bus", () => ({ emit: mocks.emit }))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    defaultWorkerOptions: {},
    getRedisConnection: vi.fn(),
    getQueueConnection: vi.fn(),
    queueNames: { enum: { chat: "chat" } },
  }
})
vi.mock("bullmq", () => ({
  Worker: class Worker {
    constructor(_queue: string, processJob: (job: unknown) => Promise<void>) {
      mocks.processJob = processJob
    }

    on() {
      // Worker event registration is not exercised here.
    }

    close() {
      return Promise.resolve()
    }
  },
  Queue: class Queue {
    add() {
      return Promise.resolve()
    }
  },
}))
vi.mock("../src/chat/utils/connection-send-gate", () => ({
  deferSendWhileAccountReconnecting: vi.fn(),
}))
vi.mock("../src/chat/utils/broadcast-sendable-guard", () => ({
  skipIfBroadcastNotSendable: mocks.skipIfBroadcastNotSendable,
}))
vi.mock("../src/lib/bootstrap", () => ({
  ensureBootstrapped: vi.fn(async () => undefined),
}))
vi.mock("../src/lib/is-blocked-workspace", () => ({
  isBlockedWorkspace: vi.fn(async () => false),
}))
vi.mock("../src/lib/is-bot-message-quota-reached", () => ({
  isBotMessageQuotaReached: vi.fn(async () => false),
}))
vi.mock("../src/lib/resolve-workspace-id", () => ({
  resolveWorkspaceId: vi.fn(async () => "ws-1"),
}))
vi.mock("../src/lib/logger", () => ({
  logger: {
    warn: mocks.warn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))
vi.mock("../src/services/integrations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/integrations")>()),
  resolveIntegrationContextFromContactInbox: vi.fn(async () => ({
    ctx: { workspaceId: "ws-1" },
    integration: { runChannelHandler: mocks.runChannelHandler },
  })),
}))

const { ChatJobAction } = await import("@chatbotx.io/worker-config")
const {
  contactInboxService,
  conversationService,
  messageService,
  reviewService,
  threadControlService,
} = await import("@chatbotx.io/business")

const review = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "c-1",
  sourceId: "review:11640681410281472",
}
const contactInbox = { id: "ci-1", inboxId: "inbox-1", channel: "messenger" }
const createdAt = new Date("2026-12-01T10:00:00.000Z")
const locator = { id: "msg-1", createdAt }

const jobs: [string, Record<string, unknown>][] = [
  [
    "sendChannelMessage",
    {
      conversation: review,
      contactInbox,
      message: { type: "message", messageType: "outgoing" },
      sendFrom: "api",
    },
  ],
  ["sendFlowMessage", { conversationId: "conv-1", flowId: "f-1", step: {} }],
  ["sendChatMessage", { conversation: review, text: "hi" }],
  [
    "sendWhatsappTemplateMessage",
    { conversation: review, contactInbox, templateId: "t", broadcastId: "b" },
  ],
  [
    "sendWhatsappTemplateToConversation",
    { conversation: review, contactInbox, templateId: "t" },
  ],
  [
    "sendMessengerTemplateMessage",
    { conversation: review, contactInbox, templateId: "t", broadcastId: "b" },
  ],
  ["sendTyping", { conversation: review, contactInbox }],
  [
    "deleteChannelMessage",
    { conversation: review, contactInbox, message: locator },
  ],
  [
    "editChannelMessage",
    { conversation: review, contactInbox, message: locator, newText: "x" },
  ],
  [
    "changeChannelMessageState",
    { conversation: review, contactInbox, message: locator, hidden: true },
  ],
  ["checkOutboundAutomatedResponse", { conversation: review }],
]

beforeAll(async () => {
  await import("../src/chat/worker")
  await vi.waitFor(() => expect(mocks.processJob).toBeTypeOf("function"))
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(
    conversationService,
    "findByIdWithContactUnscoped",
  ).mockResolvedValue(review as never)
  vi.spyOn(contactInboxService, "findRecentByContactId")
  vi.spyOn(threadControlService, "refreshForRouting").mockResolvedValue(
    contactInbox as never,
  )
  // The review message itself (its `sourceId` is the review's key): refused by
  // delete / edit, and by state changes.
  vi.spyOn(reviewService, "findForConversationSource").mockResolvedValue({
    providerReviewKey: "fb-comment-1",
  } as never)
  vi.spyOn(messageService, "findWithAttachments").mockResolvedValue({
    id: "msg-1",
    type: "comment",
    messageType: "incoming",
    sourceId: "fb-comment-1",
    conversationId: "conv-1",
    createdAt,
    attributes: {},
    contentAttributes: {},
  } as never)
})

describe("chat worker dispatch on a review conversation", () => {
  test("has a row for every chat job action that can send or change a message", () => {
    // `notifyExportResult` only logs: it has no handler and no conversation.
    const guarded = Object.values(ChatJobAction).filter(
      (action) => action !== ChatJobAction.notifyExportResult,
    )
    expect(jobs.map(([type]) => type).sort()).toEqual([...guarded].sort())
  })

  test.each(
    jobs,
  )("%s is refused by its handler: logged, nothing sent", async (type, data) => {
    await mocks.processJob?.({
      id: "job-1",
      attemptsMade: 0,
      opts: { attempts: 1 },
      data: { type, data },
    })

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: type, conversationId: "conv-1" }),
      "reviewChatJobRefused",
    )
    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
    expect(mocks.replyByOutboundAutomatedResponse).not.toHaveBeenCalled()
    // Stopped at the first line of the handler: no inbox is resolved and no
    // broadcast is looked up first.
    expect(contactInboxService.findRecentByContactId).not.toHaveBeenCalled()
    expect(mocks.skipIfBroadcastNotSendable).not.toHaveBeenCalled()
  })

  test.each([
    "deleteChannelMessage",
    "changeChannelMessageState",
  ])("%s goes through for a comment under the review", async (type) => {
    vi.spyOn(messageService, "findWithAttachments").mockResolvedValue({
      id: "msg-2",
      type: "comment",
      messageType: "incoming",
      sourceId: "fb-comment-2",
      conversationId: "conv-1",
      createdAt,
      attributes: {},
      contentAttributes: {},
    } as never)
    const data = jobs.find(([name]) => name === type)?.[1]

    // Past the guard the handler goes on to the channel and its own
    // bookkeeping; the second needs a database this harness does not have, so
    // only what happens up to the guard is asserted.
    await mocks
      .processJob?.({
        id: "job-1",
        attemptsMade: 0,
        opts: { attempts: 1 },
        data: { type, data },
      })
      ?.catch(() => undefined)

    expect(mocks.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      "reviewChatJobRefused",
    )
    expect(reviewService.findForConversationSource).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: review.sourceId,
    })
  })
})
