import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  settleFailedOutgoingMessage: vi.fn(),
  logProviderErrorForChannel: vi.fn(),
  settleCommentAutomationFailure: vi.fn(),
  loggerError: vi.fn(),
  releaseDroppedRecipient: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  broadcastService: {
    releaseDroppedRecipient: mocks.releaseDroppedRecipient,
  },
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  settleFailedOutgoingMessage: mocks.settleFailedOutgoingMessage,
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderErrorForChannel: mocks.logProviderErrorForChannel,
}))
vi.mock("../src/lib/comment-automation-anchor", () => ({
  settleCommentAutomationFailure: mocks.settleCommentAutomationFailure,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.loggerError, info: vi.fn(), warn: vi.fn() },
}))

const { BOT_MESSAGE_QUOTA_REACHED_ERROR, recordQuotaSkippedSend } =
  await import("../src/chat/handlers/record-quota-skipped-send")

type JobData = Parameters<typeof recordQuotaSkippedSend>[0]

const createdAt = "2026-11-14T00:00:00.000Z"
const commentReplyAttributes = {
  replyToCommentId: "comment-1",
  commentAutomation: { automationId: "automation-1", replyChannel: "public" },
}

function channelMessageJob(
  message: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): JobData {
  return {
    type: "sendChannelMessage",
    data: {
      conversation: {
        id: "conversation-1",
        workspaceId: "workspace-1",
        contactId: "contact-1",
      },
      contactInbox: {
        id: "contact-inbox-1",
        channel: "messenger",
        sourceId: "psid-1",
      },
      message: {
        id: "message-1",
        clientId: "client-1",
        createdAt,
        senderType: "bot",
        ...message,
      },
      ...extra,
    },
  } as unknown as JobData
}

function flowMessageJob(commentAnchor?: Record<string, unknown>): JobData {
  return {
    type: "sendFlowMessage",
    data: { commentAnchor },
  } as unknown as JobData
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settleFailedOutgoingMessage.mockResolvedValue("removed")
})

describe("recordQuotaSkippedSend", () => {
  test("removes an existing bot message and logs the quota reason to the Error Log", async () => {
    await recordQuotaSkippedSend(
      channelMessageJob({ contentAttributes: commentReplyAttributes }),
    )

    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith({
      message: expect.objectContaining({ id: "message-1", createdAt }),
      conversationId: "conversation-1",
      workspaceId: "workspace-1",
      errorMessage: BOT_MESSAGE_QUOTA_REACHED_ERROR,
      sendFrom: undefined,
      silent: false,
    })
    expect(mocks.logProviderErrorForChannel).toHaveBeenCalledWith("messenger", {
      workspaceId: "workspace-1",
      contactId: "contact-1",
      sourceId: "psid-1",
      error: new Error(BOT_MESSAGE_QUOTA_REACHED_ERROR),
    })
    expect(mocks.settleCommentAutomationFailure).toHaveBeenCalledWith({
      contentAttributes: commentReplyAttributes,
      errorDetail: BOT_MESSAGE_QUOTA_REACHED_ERROR,
    })
  })

  test("keeps a bulk broadcast message out of realtime and the Error Log", async () => {
    await recordQuotaSkippedSend(
      channelMessageJob(
        {},
        { isBulkBroadcast: true, metadata: { type: "broadcast" } },
      ),
    )

    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({ silent: true }),
    )
    expect(mocks.logProviderErrorForChannel).not.toHaveBeenCalled()
  })

  test("writes no Error Log row for a message that was kept", async () => {
    mocks.settleFailedOutgoingMessage.mockResolvedValue("kept")

    await recordQuotaSkippedSend(channelMessageJob({}, { sendFrom: "inbox" }))

    expect(mocks.settleFailedOutgoingMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sendFrom: "inbox" }),
    )
    expect(mocks.logProviderErrorForChannel).not.toHaveBeenCalled()
  })

  test("settles a comment-automation flow reply failed", async () => {
    await recordQuotaSkippedSend(
      flowMessageJob({
        commentId: "comment-1",
        replyChannel: "private",
        automationId: "automation-1",
      }),
    )

    expect(mocks.settleFailedOutgoingMessage).not.toHaveBeenCalled()
    expect(mocks.settleCommentAutomationFailure).toHaveBeenCalledWith({
      contentAttributes: {
        replyToCommentId: "comment-1",
        commentAutomation: {
          automationId: "automation-1",
          replyChannel: "private",
        },
      },
      errorDetail: BOT_MESSAGE_QUOTA_REACHED_ERROR,
    })
  })

  test.each([
    ["no anchor", undefined],
    [
      "an anchor without an automation",
      { commentId: "comment-1", replyChannel: "private" },
    ],
    [
      "a spent anchor (first DM already delivered)",
      {
        commentId: "comment-1",
        replyChannel: "private",
        automationId: "automation-1",
        spent: true,
      },
    ],
  ])("leaves a flow message with %s untouched", async (_name, anchor) => {
    await recordQuotaSkippedSend(flowMessageJob(anchor))

    expect(mocks.settleCommentAutomationFailure).not.toHaveBeenCalled()
  })

  test("does nothing for a send whose message is created by the handler", async () => {
    await recordQuotaSkippedSend({
      type: "sendChatMessage",
      data: {},
    } as unknown as JobData)

    expect(mocks.settleFailedOutgoingMessage).not.toHaveBeenCalled()
    expect(mocks.settleCommentAutomationFailure).not.toHaveBeenCalled()
    expect(mocks.releaseDroppedRecipient).not.toHaveBeenCalled()
  })

  describe.each([
    "sendMessengerTemplateMessage",
    "sendWhatsappTemplateMessage",
  ])("a dropped broadcast %s", (type) => {
    const job = {
      type,
      data: {
        broadcastId: "broadcast-1",
        conversation: { id: "conversation-1", contactId: "contact-1" },
      },
    } as unknown as JobData

    test("fails the recipient with the quota reason", async () => {
      await recordQuotaSkippedSend(job)

      expect(mocks.releaseDroppedRecipient).toHaveBeenCalledWith({
        broadcastId: "broadcast-1",
        contactId: "contact-1",
        reason: BOT_MESSAGE_QUOTA_REACHED_ERROR,
      })
      expect(mocks.settleFailedOutgoingMessage).not.toHaveBeenCalled()
    })
  })

  test("swallows its own failures so the job is still dropped", async () => {
    mocks.settleFailedOutgoingMessage.mockRejectedValueOnce(
      new Error("db down"),
    )

    await expect(
      recordQuotaSkippedSend(channelMessageJob({})),
    ).resolves.toBeUndefined()
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
  })
})
