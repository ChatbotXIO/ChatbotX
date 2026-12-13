// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockSetBotEnabledByIds = vi.fn()
const mockAssertAccess = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    setBotEnabledByIds: (...args: unknown[]) => mockSetBotEnabledByIds(...args),
  },
}))

vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: (...args: unknown[]) =>
    mockAssertAccess(...args),
}))

vi.mock("@/features/common/schema", () => ({
  bulkUpdateIdsRequest: {},
  workspaceIdrequestParams: [],
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (fn: unknown) => fn }),
    }),
  },
}))

const { disableBotAfterMemberReplyAction: untyped } = await import(
  "@/features/conversations/actions/disable-bot-after-member-reply.action"
)
const disableBotAfterMemberReplyAction = untyped as unknown as (props: {
  bindArgsParsedInputs: [string]
  parsedInput: { ids: string[] }
  ctx: {
    user: { id: string }
    workspace: { id: string }
    workspaceMember: { userId: string; permissions: string[] }
  }
}) => Promise<unknown>

const ctx = {
  user: { id: "user-1" },
  workspace: { id: "ws-1" },
  workspaceMember: { userId: "user-1", permissions: [] },
}

describe("disableBotAfterMemberReplyAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSetBotEnabledByIds.mockResolvedValue(undefined)
    mockAssertAccess.mockResolvedValue({})
  })

  test("pauses the bot and records the member reply as the reason", async () => {
    await disableBotAfterMemberReplyAction({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { ids: ["conv-1"] },
      ctx,
    })

    expect(mockAssertAccess).toHaveBeenCalledWith(
      { workspace: ctx.workspace, member: ctx.workspaceMember, user: ctx.user },
      "conv-1",
    )
    expect(mockSetBotEnabledByIds).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["conv-1"],
      botEnabled: false,
      botPauseReason: "memberReply",
      userId: "user-1",
      triggerContext: {
        triggerSource: "api",
        triggerHandler: "disableBotAfterMemberReplyAction",
        triggerType: "conversation_transferred_to_human",
      },
    })
  })

  test("a conversation outside the member's scope is refused and nothing is paused", async () => {
    mockAssertAccess.mockRejectedValueOnce(new Error("Conversation not found"))
    await expect(
      disableBotAfterMemberReplyAction({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { ids: ["conv-9"] },
        ctx,
      }),
    ).rejects.toThrow("Conversation not found")
    expect(mockSetBotEnabledByIds).not.toHaveBeenCalled()
  })
})
