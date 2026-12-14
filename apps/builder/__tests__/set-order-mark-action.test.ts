// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockApplyOrderMark = vi.fn()
const mockAssertAccess = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    applyOrderMark: (...args: unknown[]) => mockApplyOrderMark(...args),
  },
}))

vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: (...args: unknown[]) =>
    mockAssertAccess(...args),
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (fn: unknown) => fn }),
    }),
  },
}))

const { setOrderMarkAction: untyped } = await import(
  "@/features/conversations/actions/set-order-mark.action"
)
const setOrderMarkAction = untyped as unknown as (props: {
  bindArgsParsedInputs: [string, string]
  parsedInput: { marked: boolean }
  ctx: {
    workspace: { id: string }
    workspaceMember: { id: string }
    user: { id: string }
  }
}) => Promise<unknown>

const ctx = {
  workspace: { id: "ws-1" },
  workspaceMember: { id: "member-1" },
  user: { id: "user-1" },
}

describe("setOrderMarkAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("scopes the caller to the conversation, then marks it", async () => {
    const conversation = { id: "c-1", sourceId: "post-1:comment-1" }
    mockAssertAccess.mockResolvedValueOnce(conversation)
    mockApplyOrderMark.mockResolvedValueOnce({ orderMarkedAt: null })

    const result = await setOrderMarkAction({
      bindArgsParsedInputs: ["ws-1", "c-1"],
      parsedInput: { marked: true },
      ctx,
    })

    expect(mockAssertAccess).toHaveBeenCalledWith(
      {
        workspace: ctx.workspace,
        member: ctx.workspaceMember,
        user: ctx.user,
      },
      "c-1",
    )
    expect(mockApplyOrderMark).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversation,
      marked: true,
    })
    expect(result).toEqual({ orderMarkedAt: null })
  })

  test("a conversation outside the member's scope is not found and is never marked", async () => {
    mockAssertAccess.mockRejectedValueOnce(new Error("Conversation not found"))

    await expect(
      setOrderMarkAction({
        bindArgsParsedInputs: ["ws-1", "c-2"],
        parsedInput: { marked: true },
        ctx,
      }),
    ).rejects.toThrow("Conversation not found")
    expect(mockApplyOrderMark).not.toHaveBeenCalled()
  })
})
