import type {
  ContactInboxModel,
  ContactModel,
  ConversationModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ContactVariableContext } from "../src/schema"

const { mockListIncomingTextsByContactInbox, mockListIdsByContactId } =
  vi.hoisted(() => ({
    mockListIncomingTextsByContactInbox: vi.fn(),
    mockListIdsByContactId: vi.fn(),
  }))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: { listIdsByContactId: mockListIdsByContactId },
  messageService: {
    listIncomingTextsByContactInbox: mockListIncomingTextsByContactInbox,
  },
}))

const { getQueuedMessages } = await import("../src/helpers/queued-messages")

const contact = {
  id: "contact-1",
  workspaceId: "workspace-1",
} as ContactModel

const workspace = {
  id: "workspace-1",
} as WorkspaceModel

const createContext = (
  contactInbox: ContactInboxModel | null,
  conversation: ConversationModel | null = null,
): ContactVariableContext => ({
  contact,
  contactInbox,
  conversation,
  workspace,
})

const createContactInbox = (
  overrides: Partial<ContactInboxModel> = {},
): ContactInboxModel =>
  ({
    id: "contact-inbox-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    firstInteractionAt: null,
    lastOutboundMessageAt: null,
    ...overrides,
  }) as ContactInboxModel

describe("getQueuedMessages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListIdsByContactId.mockResolvedValue([
      "conversation-1",
      "conversation-2",
    ])
  })

  test("uses last outbound message time before older fallback anchors", async () => {
    const sinceTime = new Date("2026-01-03T00:00:00.000Z")
    mockListIncomingTextsByContactInbox.mockResolvedValue(["new", "old"])

    await expect(
      getQueuedMessages(
        createContext(
          createContactInbox({
            firstInteractionAt: new Date("2026-01-02T00:00:00.000Z"),
            lastOutboundMessageAt: sinceTime,
          }),
        ),
      ),
    ).resolves.toBe("old\nnew")

    expect(mockListIncomingTextsByContactInbox).toHaveBeenCalledWith({
      contactInboxId: "contact-inbox-1",
      conversationIds: [],
      limit: 50,
      sinceTime,
      workspaceId: "workspace-1",
    })
    expect(mockListIdsByContactId).not.toHaveBeenCalled()
  })

  test("with no outgoing message yet, reads from the beginning: first interaction and creation dates are never used as a lower bound", async () => {
    mockListIncomingTextsByContactInbox.mockResolvedValue(["hello"])

    await getQueuedMessages(
      createContext(
        createContactInbox({
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          firstInteractionAt: new Date("2026-01-02T00:00:00.000Z"),
        }),
      ),
    )

    expect(mockListIncomingTextsByContactInbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ sinceTime: undefined }),
    )
  })

  test("reads the whole contact inbox, in a direct chat and in a comment thread alike", async () => {
    mockListIncomingTextsByContactInbox.mockResolvedValue(["hello"])

    for (const sourceId of [null, "post-1"]) {
      await getQueuedMessages(
        createContext(createContactInbox(), {
          id: "conversation-1",
          sourceId,
        } as ConversationModel),
      )
      const [call] = mockListIncomingTextsByContactInbox.mock.lastCall ?? []
      expect(call).toMatchObject({
        conversationIds: ["conversation-1", "conversation-2"],
      })
    }
  })

  test("looks up the contact's conversation ids by contact id", async () => {
    mockListIncomingTextsByContactInbox.mockResolvedValue(["hello"])

    await getQueuedMessages(createContext(createContactInbox()))

    expect(mockListIdsByContactId).toHaveBeenCalledWith({
      contactId: "contact-1",
      workspaceId: "workspace-1",
    })
  })

  test("returns null for empty results", async () => {
    mockListIncomingTextsByContactInbox.mockResolvedValue([])

    await expect(
      getQueuedMessages(createContext(createContactInbox())),
    ).resolves.toBeNull()
  })

  test("returns null without querying when contact inbox is unavailable", async () => {
    await expect(getQueuedMessages(createContext(null))).resolves.toBeNull()

    expect(mockListIncomingTextsByContactInbox).not.toHaveBeenCalled()
    expect(mockListIdsByContactId).not.toHaveBeenCalled()
  })
})
