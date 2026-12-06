// @vitest-environment node
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"

const clientUsed = vi.hoisted(() => ({ name: "" }))
const mocks = vi.hoisted(() => ({
  assertConversationAccessForCaller: vi.fn(),
  resolveContactInboxForConversation: vi.fn(),
  sendManualEvent: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    resolveContactInboxForConversation:
      mocks.resolveContactInboxForConversation,
  },
  sendManualEvent: mocks.sendManualEvent,
  metaCapiManualErrors: {
    notConnected: { code: "metaCapiNotConnected" },
    valueInvalid: { code: "metaCapiValueInvalid" },
  },
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: mocks.assertConversationAccessForCaller,
}))
vi.mock("@/features/meta-conversions/schema/manual-event", () => ({
  sendManualCapiEventSchema: {},
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `t:${key}`,
}))
// Expired trials are refused by the workspace client (invariant 14) and a member
// needs `conversions`: the action must be built on `conversionsActionClient`
// (the plain workspace client plus that permission), not the allow-expired one.
vi.mock("@/lib/safe-action", () => {
  const chain = (name: string) => {
    const link = {
      inputSchema: () => link,
      bindArgsSchemas: () => link,
      action: (fn: unknown) => {
        clientUsed.name = name
        return fn
      },
    }
    return link
  }
  return {
    workspaceActionClient: chain("plain"),
    conversionsActionClient: chain("conversions"),
    workspaceActionClientAllowExpired: chain("allowExpired"),
  }
})

const { sendManualCapiEventAction: untyped } = await import(
  "@/features/meta-conversions/actions/send-manual-capi-event.action"
)
const sendAction = untyped as unknown as (props: {
  bindArgsParsedInputs: [string, string]
  parsedInput: Record<string, string>
  ctx: unknown
}) => Promise<unknown>

const ctx = {
  workspace: { id: "ws-1", targetCountry: "VN" },
  workspaceMember: { userId: "u-1", permissions: {} },
  user: { id: "u-1" },
}
const conversation = { id: "conv-1", workspaceId: "ws-1" }
const parsedInput = {
  eventName: "Purchase",
  value: "19.99",
  currency: "USD",
  orderId: "ORD-1",
  idempotencyKey: "key-1",
}

const run = () =>
  sendAction({ bindArgsParsedInputs: ["ws-1", "conv-1"], parsedInput, ctx })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertConversationAccessForCaller.mockResolvedValue(conversation)
  mocks.resolveContactInboxForConversation.mockResolvedValue({ id: "ci-1" })
  mocks.sendManualEvent.mockResolvedValue({ id: "evt-1", duplicate: false })
})

describe("sendManualCapiEventAction", () => {
  test("is built on the conversions client: a member needs the permission and an expired trial is refused", () => {
    expect(clientUsed.name).toBe("conversions")
  })

  test("sends through the composer's contact inbox as the acting user, for this conversation", async () => {
    await expect(run()).resolves.toEqual({ id: "evt-1", duplicate: false })

    expect(mocks.assertConversationAccessForCaller).toHaveBeenCalledWith(
      {
        workspace: ctx.workspace,
        member: ctx.workspaceMember,
        user: ctx.user,
      },
      "conv-1",
    )
    expect(mocks.resolveContactInboxForConversation).toHaveBeenCalledWith({
      conversation,
      workspaceId: "ws-1",
    })
    expect(mocks.sendManualEvent).toHaveBeenCalledWith({
      workspace: ctx.workspace,
      contactInbox: { id: "ci-1" },
      eventName: "Purchase",
      value: "19.99",
      currency: "USD",
      orderId: "ORD-1",
      email: undefined,
      phone: undefined,
      idempotencyKey: "key-1",
      createdById: "u-1",
      conversationId: "conv-1",
    })
  })

  test("sends nothing when the conversation is outside the member's scope", async () => {
    mocks.assertConversationAccessForCaller.mockRejectedValue(
      new Error("Conversation not found"),
    )

    await expect(run()).rejects.toThrow("Conversation not found")
    expect(mocks.resolveContactInboxForConversation).not.toHaveBeenCalled()
    expect(mocks.sendManualEvent).not.toHaveBeenCalled()
  })

  test("re-throws a declared refusal in the member's language, keeping code and status", async () => {
    mocks.sendManualEvent.mockRejectedValue(
      new ChatbotXException("English", "metaCapiNotConnected", 409),
    )

    await expect(run()).rejects.toMatchObject({
      message: "t:notConnected",
      code: "metaCapiNotConnected",
      httpStatusCode: 409,
    })
  })

  test("passes an undeclared error through untouched", async () => {
    const boom = new ChatbotXException("Other", "somethingElse", 500)
    mocks.sendManualEvent.mockRejectedValue(boom)

    await expect(run()).rejects.toBe(boom)
  })
})
