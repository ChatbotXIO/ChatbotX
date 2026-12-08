import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockRecordRuleOccurrencesNow, mockChatQueueAdd } = vi.hoisted(() => ({
  mockRecordRuleOccurrencesNow: vi.fn().mockResolvedValue(undefined),
  mockChatQueueAdd: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business/leaderboard", () => ({
  enqueueLeaderboardAward: vi.fn().mockResolvedValue(false),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactActivityService: {
    recordKeywordMatch: vi.fn().mockResolvedValue(true),
  },
  adsConversionService: {
    recordRuleOccurrencesNow: mockRecordRuleOccurrencesNow,
  },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      flowModel: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    },
  },
}))

vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: vi.fn(() => "webhook"),
}))

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: vi.fn().mockResolvedValue({}),
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: { sendChatMessage: "sendChatMessage" },
  IntegrationJobAction: { sendFlow: "sendFlow" },
  chatQueue: { add: mockChatQueueAdd },
  integrationQueue: { add: vi.fn().mockResolvedValue(undefined) },
}))

const { dispatchAutomatedResponseReply } = await import("../src/dispatch-reply")

const baseConversation = {
  id: "conversation-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
} as never

function buildContactInbox(channel: string) {
  return {
    id: "ci-1",
    contactId: "contact-1",
    inboxId: "inbox-1",
    channel,
  } as never
}

describe("dispatchAutomatedResponseReply ads conversion keywordMatched trigger (stored before the reply is dispatched)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("stores the keywordMatched occurrence on match for an inbound whatsapp rule", async () => {
    const matched = await dispatchAutomatedResponseReply({
      conversation: baseConversation,
      contactInbox: buildContactInbox("whatsapp"),
      messageId: "msg-1",
      text: "hello",
      rules: [
        {
          id: "ar-1",
          type: "inbound",
          keywords: ["hello"],
          flowId: null,
          text: "hi there",
        },
      ],
      triggerType: "contact_message_in",
    })

    expect(matched).toBe(true)
    expect(mockRecordRuleOccurrencesNow).toHaveBeenCalledTimes(1)
    expect(mockRecordRuleOccurrencesNow).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      subjects: [
        {
          contactId: "contact-1",
          contactInboxId: "ci-1",
          occurredAt: expect.any(Date),
          // The message id with the rule's: a retry of the job lands on the same key.
          occurrenceId: "msg-1-ar-1",
          occurrence: { type: "keywordMatched", automatedResponseId: "ar-1" },
        },
      ],
    })
  })

  test("does not store an occurrence for an outbound-type rule (e.g. Page/agent-reply keywords)", async () => {
    await dispatchAutomatedResponseReply({
      conversation: baseConversation,
      contactInbox: buildContactInbox("whatsapp"),
      messageId: "msg-1",
      text: "hello",
      rules: [
        {
          id: "ar-1",
          type: "outbound",
          keywords: ["hello"],
          flowId: null,
          text: "hi there",
        },
      ],
      triggerType: "agent_message_out",
    })

    expect(mockRecordRuleOccurrencesNow).not.toHaveBeenCalled()
  })

  test("a failed store rejects before the reply is dispatched, so the job retries and sends nothing twice", async () => {
    mockRecordRuleOccurrencesNow.mockRejectedValueOnce(new Error("db down"))

    await expect(
      dispatchAutomatedResponseReply({
        conversation: baseConversation,
        contactInbox: buildContactInbox("whatsapp"),
        messageId: "msg-1",
        text: "hello",
        rules: [
          {
            id: "ar-1",
            type: "inbound",
            keywords: ["hello"],
            flowId: null,
            text: "hi there",
          },
        ],
        triggerType: "contact_message_in",
      }),
    ).rejects.toThrow("db down")

    expect(mockChatQueueAdd).not.toHaveBeenCalled()
  })

  test("does not store an occurrence for a channel without ad attribution", async () => {
    await dispatchAutomatedResponseReply({
      conversation: baseConversation,
      contactInbox: buildContactInbox("telegram"),
      messageId: "msg-1",
      text: "hello",
      rules: [
        {
          id: "ar-1",
          type: "inbound",
          keywords: ["hello"],
          flowId: null,
          text: "hi there",
        },
      ],
      triggerType: "contact_message_in",
    })

    expect(mockRecordRuleOccurrencesNow).not.toHaveBeenCalled()
  })

  test("does not store an occurrence when no rule matches", async () => {
    await dispatchAutomatedResponseReply({
      conversation: baseConversation,
      contactInbox: buildContactInbox("whatsapp"),
      messageId: "msg-1",
      text: "goodbye",
      rules: [
        {
          id: "ar-1",
          type: "inbound",
          keywords: ["hello"],
          flowId: null,
          text: "hi there",
        },
      ],
      triggerType: "contact_message_in",
    })

    expect(mockRecordRuleOccurrencesNow).not.toHaveBeenCalled()
  })

  test("stores the matched rule's own id, not a different rule in the list", async () => {
    await dispatchAutomatedResponseReply({
      conversation: baseConversation,
      contactInbox: buildContactInbox("whatsapp"),
      messageId: "msg-1",
      text: "hello",
      rules: [
        {
          id: "ar-unrelated",
          type: "inbound",
          keywords: ["bye"],
          flowId: null,
          text: "see ya",
        },
        {
          id: "ar-matched",
          type: "inbound",
          keywords: ["hello"],
          flowId: null,
          text: "hi there",
        },
      ],
      triggerType: "contact_message_in",
    })

    expect(mockRecordRuleOccurrencesNow).toHaveBeenCalledTimes(1)
    expect(mockRecordRuleOccurrencesNow).toHaveBeenCalledWith(
      expect.objectContaining({
        subjects: [
          expect.objectContaining({
            occurrence: {
              type: "keywordMatched",
              automatedResponseId: "ar-matched",
            },
          }),
        ],
      }),
    )
  })
})
