import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: {
  input: Record<string, string>
  context: unknown
}) => Promise<unknown>

const { authorizedAPI, handlersByPath } = vi.hoisted(() => {
  const handlersByPath: Record<string, Handler> = {}
  const makeProcedure = () => {
    let currentPath: string | undefined
    const procedure = {
      route: (config: { path: string }) => {
        currentPath = config.path
        return procedure
      },
      input: () => procedure,
      use: () => procedure,
      output: () => procedure,
      errors: () => procedure,
      handler: (handler: Handler) => {
        if (currentPath) {
          handlersByPath[currentPath] = handler
        }
        return { handler }
      },
    }
    return procedure
  }
  return {
    authorizedAPI: {
      route: (config: { path: string }) => makeProcedure().route(config),
    },
    handlersByPath,
  }
})

const mocks = vi.hoisted(() => ({
  assertConversationAccessForCaller: vi.fn(),
  resolveContactInboxForConversation: vi.fn(),
  getConversationSignalState: vi.fn(),
}))

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: vi.fn(),
}))
vi.mock("@/features/contacts/permissions", () => ({
  canViewContactEmailAndPhone: (permissions: { emailAndPhone?: boolean }) =>
    permissions.emailAndPhone === true,
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: mocks.assertConversationAccessForCaller,
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    resolveContactInboxForConversation:
      mocks.resolveContactInboxForConversation,
  },
  getConversationSignalState: mocks.getConversationSignalState,
  metaCapiFailureReasons: [],
  metaCapiSupportStates: ["supported"],
}))
vi.mock("@/features/meta-conversions/schema/manual-event", () => ({
  conversationSignalStateRequest: {},
  conversationSignalStateResponse: {},
}))

await import("@/features/meta-conversions/api/private")

const STATE_PATH =
  "/workspaces/{workspaceId}/conversations/{conversationId}/meta-capi-signal"

const context = {
  workspace: { id: "ws-1", targetCountry: "VN" },
  workspaceMember: { userId: "u-1", permissions: {} },
  user: { id: "u-1" },
}
const conversation = { id: "conv-1", workspaceId: "ws-1" }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertConversationAccessForCaller.mockResolvedValue(conversation)
  mocks.resolveContactInboxForConversation.mockResolvedValue({
    id: "ci-1",
    inboxId: "inbox-1",
  })
})

describe("meta CAPI signal private API", () => {
  test("signalState checks member access, then reads the inbox a composer send would use", async () => {
    const state = { support: "supported", connection: "connected" }
    mocks.getConversationSignalState.mockResolvedValue(state)

    const result = await handlersByPath[STATE_PATH]?.({
      input: { workspaceId: "ws-1", conversationId: "conv-1" },
      context,
    })

    // `conversions` is not held by this member: the popover is told it cannot send.
    expect(result).toEqual({ ...state, canSend: false })
    expect(mocks.assertConversationAccessForCaller).toHaveBeenCalledWith(
      {
        workspace: context.workspace,
        member: context.workspaceMember,
        user: context.user,
      },
      "conv-1",
    )
    // No `inboxId`: the same rule as a composer send.
    expect(mocks.resolveContactInboxForConversation).toHaveBeenCalledWith({
      conversation,
      workspaceId: "ws-1",
    })
    expect(mocks.getConversationSignalState).toHaveBeenCalledWith({
      workspace: context.workspace,
      contactInbox: { id: "ci-1", inboxId: "inbox-1" },
      includeCustomerIdentifier: false,
    })
  })

  test("signalState asks for the customer identifier only when the member may see email and phone", async () => {
    mocks.getConversationSignalState.mockResolvedValue({})

    await handlersByPath[STATE_PATH]?.({
      input: { workspaceId: "ws-1", conversationId: "conv-1" },
      context: {
        ...context,
        workspaceMember: {
          userId: "u-1",
          permissions: { emailAndPhone: true },
        },
      },
    })

    expect(mocks.getConversationSignalState).toHaveBeenCalledWith(
      expect.objectContaining({ includeCustomerIdentifier: true }),
    )
  })

  test.each([
    ["conversions", { conversions: true }],
    ["superAdmin", { superAdmin: true }],
  ])("signalState tells a member with %s that they can send", async (_name, permissions) => {
    mocks.getConversationSignalState.mockResolvedValue({})

    const result = await handlersByPath[STATE_PATH]?.({
      input: { workspaceId: "ws-1", conversationId: "conv-1" },
      context: {
        ...context,
        workspaceMember: { userId: "u-1", permissions },
      },
    })

    expect(result).toEqual({ canSend: true })
  })

  test("signalState reads nothing for a conversation outside the member's scope", async () => {
    mocks.assertConversationAccessForCaller.mockRejectedValue(
      new Error("Conversation not found"),
    )

    await expect(
      handlersByPath[STATE_PATH]?.({
        input: { workspaceId: "ws-1", conversationId: "conv-2" },
        context,
      }),
    ).rejects.toThrow("Conversation not found")
    expect(mocks.getConversationSignalState).not.toHaveBeenCalled()
  })
})
