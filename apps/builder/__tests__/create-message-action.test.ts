// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockFindByOrFail = vi.fn()
const mockResolveContactInboxForConversation = vi.fn()
const mockCreateOutgoing = vi.fn()
const captured = vi.hoisted(() => ({
  schema: null as null | { parse: (input: unknown) => unknown },
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findByOrFail: (...args: unknown[]) => mockFindByOrFail(...args),
    resolveContactInboxForConversation: (...args: unknown[]) =>
      mockResolveContactInboxForConversation(...args),
  },
  messageService: {
    assertManualSendWindowOpen: vi.fn().mockResolvedValue(undefined),
    createOutgoing: (...args: unknown[]) => mockCreateOutgoing(...args),
  },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: (schema: { parse: (input: unknown) => unknown }) => {
        captured.schema = schema
        return { action: (fn: unknown) => fn }
      },
    }),
  },
}))

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { createMessageAction: createMessageActionUntyped } = await import(
  "../src/features/messages/actions/create-message.action"
)
const createMessageAction = createMessageActionUntyped as unknown as (
  props: unknown,
) => Promise<unknown>

/** What the action receives: the input after its own (real) input schema. */
const parsedByActionSchema = (input: unknown): unknown => {
  if (!captured.schema) {
    throw new Error("the action did not register an input schema")
  }
  return captured.schema.parse(input)
}

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
}

const contactInbox = {
  id: "ci-1",
  inboxId: "inbox-1",
  contactId: "contact-1",
  channel: "messenger",
}

beforeEach(() => {
  vi.clearAllMocks()
  mockFindByOrFail.mockResolvedValue(conversation)
  mockResolveContactInboxForConversation.mockResolvedValue(contactInbox)
  mockCreateOutgoing.mockResolvedValue({ id: "msg-1" })
})

describe("createMessageAction", () => {
  test("looks up the conversation scoped to the workspace", async () => {
    await createMessageAction({
      bindArgsParsedInputs: ["ws-1", "conv-1"],
      parsedInput: { text: "hello" },
      ctx: { user: { id: "user-1" } },
    } as never)

    expect(mockFindByOrFail).toHaveBeenCalledWith({
      where: { id: "conv-1", workspaceId: "ws-1" },
    })
  })

  test("resolves the contact inbox via resolveContactInboxForConversation", async () => {
    await createMessageAction({
      bindArgsParsedInputs: ["ws-1", "conv-1"],
      parsedInput: { text: "hello", inboxId: "inbox-2" },
      ctx: { user: { id: "user-1" } },
    } as never)

    expect(mockResolveContactInboxForConversation).toHaveBeenCalledWith({
      conversation,
      workspaceId: "ws-1",
      inboxId: "inbox-2",
    })
  })

  test("propagates a not-found error when no contact inbox can be resolved", async () => {
    mockResolveContactInboxForConversation.mockRejectedValue(
      new Error("Inbox not found"),
    )

    await expect(
      createMessageAction({
        bindArgsParsedInputs: ["ws-1", "conv-1"],
        parsedInput: { text: "hello" },
        ctx: { user: { id: "user-1" } },
      } as never),
    ).rejects.toThrow("Inbox not found")

    expect(mockCreateOutgoing).not.toHaveBeenCalled()
  })

  test("delegates to messageService.createOutgoing with the resolved conversation and contact inbox", async () => {
    const result = await createMessageAction({
      bindArgsParsedInputs: ["ws-1", "conv-1"],
      parsedInput: { text: "hello", clientId: "client-1" },
      ctx: { user: { id: "user-1" } },
    } as never)

    expect(mockCreateOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input: { text: "hello", clientId: "client-1" },
      user: { id: "user-1" },
      sendFrom: "inbox",
    })
    expect(result).toEqual({ id: "msg-1" })
  })

  test("sends a product message on the inbox the composer showed, with the routing bypass", async () => {
    const parsedInput = {
      products: {
        display: "products",
        body: "Look",
        sections: [{ productIds: ["1", "2"] }],
      },
      inboxId: "inbox-2",
      bypassThreadControlLock: true,
    }

    await createMessageAction({
      bindArgsParsedInputs: ["ws-1", "conv-1"],
      parsedInput,
      ctx: { user: { id: "user-1" } },
    } as never)

    expect(mockResolveContactInboxForConversation).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-2" }),
    )
    expect(mockCreateOutgoing).toHaveBeenCalledWith({
      conversation,
      contactInbox,
      input: parsedInput,
      user: { id: "user-1" },
      sendFrom: "inbox",
    })
  })

  describe("a refusal before anything was created", () => {
    const refusal = () =>
      new ChatbotXException("closed", "messagingWindowClosed", 409)

    test("a text-only part of a batch comes back as a typed refusal", async () => {
      mockCreateOutgoing.mockRejectedValue(refusal())

      const result = await createMessageAction({
        bindArgsParsedInputs: ["ws-1", "conv-1"],
        parsedInput: parsedByActionSchema({ text: "hello", isBatchPart: true }),
        ctx: { user: { id: "user-1" } },
      } as never)

      expect(result).toEqual({
        sendRefused: { message: "messages.messagingWindowClosed" },
      })
      expect(mockCreateOutgoing).toHaveBeenCalledWith(
        expect.objectContaining({ input: { text: "hello" } }),
      )
    })

    test("an ordinary text send still throws", async () => {
      mockCreateOutgoing.mockRejectedValue(refusal())

      await expect(
        createMessageAction({
          bindArgsParsedInputs: ["ws-1", "conv-1"],
          parsedInput: { text: "hello" },
          ctx: { user: { id: "user-1" } },
        } as never),
      ).rejects.toThrow("messages.messagingWindowClosed")
    })

    describe("when the conversation or inbox cannot be resolved", () => {
      const notFound = () =>
        new ChatbotXException("Inbox not found", "notFound", 404)
      const run = (input: unknown) =>
        createMessageAction({
          bindArgsParsedInputs: ["ws-1", "conv-1"],
          parsedInput: parsedByActionSchema(input),
          ctx: { user: { id: "user-1" } },
        } as never)

      test("a batch part comes back as a typed refusal", async () => {
        mockResolveContactInboxForConversation.mockRejectedValue(notFound())

        expect(
          await run({ text: "hello", isBatchPart: true, inboxId: "123" }),
        ).toEqual({
          sendRefused: { message: "Inbox not found" },
        })
        expect(mockCreateOutgoing).not.toHaveBeenCalled()
      })

      test("an attachments send comes back as a typed refusal", async () => {
        mockFindByOrFail.mockRejectedValue(notFound())

        expect(
          await run({ attachments: [{ uploadId: "123" }], inboxId: "123" }),
        ).toEqual({
          sendRefused: { message: "Inbox not found" },
        })
        expect(mockCreateOutgoing).not.toHaveBeenCalled()
      })

      test("an ordinary text send still throws", async () => {
        mockResolveContactInboxForConversation.mockRejectedValue(notFound())

        await expect(run({ text: "hello" })).rejects.toThrow("Inbox not found")
      })

      test("a server error stays unknown", async () => {
        mockResolveContactInboxForConversation.mockRejectedValue(
          new ChatbotXException("boom", "internal", 500),
        )

        await expect(run({ text: "hello", isBatchPart: true })).rejects.toThrow(
          "boom",
        )
      })
    })

    test("a server error on a batch part stays unknown", async () => {
      mockCreateOutgoing.mockRejectedValue(
        new ChatbotXException("boom", "internal", 500),
      )

      await expect(
        createMessageAction({
          bindArgsParsedInputs: ["ws-1", "conv-1"],
          parsedInput: parsedByActionSchema({
            text: "hello",
            isBatchPart: true,
          }),
          ctx: { user: { id: "user-1" } },
        } as never),
      ).rejects.toThrow("boom")
    })
  })
})
