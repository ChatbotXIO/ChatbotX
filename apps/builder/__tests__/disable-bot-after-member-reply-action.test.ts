// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockSetBotEnabledByIds = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    setBotEnabledByIds: (...args: unknown[]) => mockSetBotEnabledByIds(...args),
  },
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
  ctx: { user: { id: string } }
}) => Promise<unknown>

describe("disableBotAfterMemberReplyAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSetBotEnabledByIds.mockResolvedValue(undefined)
  })

  test("pauses the bot and records the member reply as the reason", async () => {
    await disableBotAfterMemberReplyAction({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { ids: ["conv-1"] },
      ctx: { user: { id: "user-1" } },
    })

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
})
